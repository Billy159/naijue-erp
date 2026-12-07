import type { ProductManagementCandidateKind, ProductManagementCandidatePage, ProductManagementCandidateQuery, ProductManagementFilter, ProductManagementListPage, ProductManagementListQuery, ProductManagementPageSize } from '../../../../packages/application/src/product-read-services.ts';
import { LatestQuery, type QueryRead } from '../loading/index.ts';
import type { ProductReadOnlyReader, ProductParameters } from '../inventory/index.ts';
import type { Selection, InventoryFilter, InventoryParameters } from '../inventory/index.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../transport/index.ts';
import type { DictionaryBrowserReader } from '../product-settings/index.ts';
import type { RouteStylesheet } from '../application/contracts.ts';
import { parseProductBarcodeQuery, parseProductDetailsPageQuery, parseProductStockOverviewQuery, type ProductBarcodeQuery, type ProductBarcodeQueryResult, type ProductDetailsPageQuery, type ProductPriceDetails, type ProductWarehouseStockPage, type ProductStockOverviewQuery, type ProductStockOverviewResult, type ProductBarcodePage, type ProductBarcodeRecordQuery, type ProductBarcodeSkuQuery, type ProductBarcodeSkuPage } from '../../../../packages/application/src/product-read-services.ts';
import type { ReadIdentity, ReadScope } from '../loading/index.ts';
import { DomainError } from '../../../../packages/domain/src/index.ts';
import { parseProductMaintenanceCandidates, parseProductMaintenanceCommandV2, parseProductMaintenanceMediaCommandV2, type ProductBarcodeInput, type ProductMaintenanceCommandV2, type ProductMaintenanceDetailV2, type ProductMaintenanceMediaCommandV2, type ProductMaintenanceResult, type ProductSkuInput, type ProductWriteValuesV2, type ProductMaintenanceCandidatePage, type ProductMaintenanceCandidateQuery } from '../../../../packages/application/src/product-maintenance-service.ts';
import { exactRecord, isLowercaseUuid, isSafeVersion, validateMaintenanceCommandReceipt, validateMaintenanceMutationResult, type MaintenanceErrorKind } from '../transport/index.ts';
import type { CatalogueMaintenanceCapability, CatalogueSettingsBrowserReader } from '../product-settings/index.ts';
import { entityId } from '../../../../packages/domain/src/index.ts';
import { createCommandHttpTransport, defaultCommandStatusKind } from '../transport/index.ts';
import { snapshotQueryParameters } from '../loading/index.ts';
export type { ProductAggregate, ProductBarcodeInput, ProductMaintenanceCandidateKind, ProductMaintenanceCandidatePage, ProductMaintenanceCandidateQuery, ProductMaintenanceCommandV2, ProductMaintenanceDetailV2, ProductMaintenanceResult, ProductSkuInput, ProductWriteValuesV2 } from '../../../../packages/application/src/product-maintenance-service.ts';

export type { ProductManagementCandidateKind, ProductManagementCandidatePage, ProductManagementCandidateQuery, ProductManagementFilter, ProductManagementListPage, ProductManagementListQuery, ProductManagementPageSize };
export interface ProductManagementReader {
  readList(read: QueryRead<ProductManagementListQuery>): Promise<ProductManagementListPage>;
  readCandidates(read: QueryRead<ProductManagementCandidateQuery>): Promise<ProductManagementCandidatePage>;
}
export interface ProductManagementProductCapability {
  readonly reader: ProductReadOnlyReader;
  readonly loadStyles: () => Promise<unknown>;
}
export type ProductFilterDraft = Readonly<Record<ProductManagementCandidateKind, readonly Selection[]>>;
export const emptyProductFilter = (): ProductFilterDraft => ({ product: [], category: [], year: [], season: [], supplier: [], fit: [], thickness: [], shape: [] });
export function productFilterParameters(draft: ProductFilterDraft): ProductManagementFilter {
  return { productIds: draft.product.map(item => item.id), categoryIds: draft.category.map(item => item.id), years: draft.year.map(item => item.id),
    seasonIds: draft.season.map(item => item.id), supplierIds: draft.supplier.map(item => item.id), fitIds: draft.fit.map(item => item.id),
    thicknesses: draft.thickness.map(item => item.id), shapeCodes: draft.shape.map(item => item.id) };
}

export interface ProductScrollPosition { readonly ancestorDepth: number; readonly top: number; readonly left: number }
export interface ProductReturnContext {
  readonly version: 1; readonly product: Selection; readonly view: 'editor' | 'read-only'; readonly tab: 'stock';
  readonly filterDraft: ProductFilterDraft; readonly appliedQuery: ProductManagementListQuery | null;
  readonly advanced: boolean; readonly initialPageSize: ProductManagementPageSize;
  readonly listScroll: readonly ProductScrollPosition[];
  readonly tableScroll: { readonly top: number; readonly left: number };
}
export interface ProductInventoryNavigationRequest { readonly product: Selection; readonly returnContext: ProductReturnContext }
export function createProductManagementHttpReader(options: HttpQueryOptions): ProductManagementReader {
  const query = createHttpJsonQuery(options);
  return Object.freeze<ProductManagementReader>({
    readList: read => query.post('/product-management/query', read.parameters, read.signal, value => checkedProductManagementResponse(value, read.parameters)),
    readCandidates: read => query.post('/product-management/candidates/query', read.parameters, read.signal, value => checkedProductManagementCandidates(value, read.parameters)),
  });
}
export const productReadOnlyPageTabs = ['base', 'specs', 'barcodes', 'prices', 'images', 'stock'] as const;
export type ProductReadOnlyPageTab = typeof productReadOnlyPageTabs[number];
export interface ProductFullPageReadOnlyReader {
  readonly base?: { readonly read: ProductReadOnlyReader['readProductBasics'] };
  readonly specs?: { readonly read: ProductReadOnlyReader['readProductSpecifications'] };
  readonly barcodes?: { readonly read: (read: QueryRead<ProductBarcodeQuery>) => Promise<ProductBarcodeQueryResult | null>;
    readonly schemeReader?: Pick<DictionaryBrowserReader, 'readBarcodeScheme'> };
  readonly prices?: { readonly read: (read: QueryRead<ProductParameters>) => Promise<ProductPriceDetails | null> };
  readonly stock?: { readonly read: (read: QueryRead<ProductDetailsPageQuery>) => Promise<ProductWarehouseStockPage | null>;
    readonly readOverview?: (read: QueryRead<ProductStockOverviewQuery>) => Promise<ProductStockOverviewResult | null> };
  readonly images?: { readonly read: ProductReadOnlyReader['readProductImages']; readonly readImage: ProductReadOnlyReader['readProductImage'];
    readonly classified?: { readonly media: ProductEditorMediaReader; readonly readSpecifications: ProductReadOnlyReader['readProductSpecifications'] } };
}
export interface ProductFullPageConfiguration { readonly stylesheet: RouteStylesheet; readonly allowedTabs: readonly ProductReadOnlyPageTab[]; readonly initialTab: ProductReadOnlyPageTab; readonly reader: ProductFullPageReadOnlyReader }
export const existingProductFullPageReader = (reader: ProductReadOnlyReader): ProductFullPageReadOnlyReader => ({ base: { read: r => reader.readProductBasics(r) }, specs: { read: r => reader.readProductSpecifications(r) }, images: { read: r => reader.readProductImages(r), readImage: r => reader.readProductImage(r) } });
export const productPricesResponse = (value: unknown, _p: ProductParameters): ProductPriceDetails | null => value as ProductPriceDetails | null;
export function productBarcodesResponse(value: unknown, parameters: ProductBarcodeSkuQuery): ProductBarcodeSkuPage | null;
export function productBarcodesResponse(value: unknown, parameters: ProductBarcodeRecordQuery): ProductBarcodePage | null;
export function productBarcodesResponse(value: unknown, parameters: ProductBarcodeQuery): ProductBarcodeQueryResult | null;
export function productBarcodesResponse(value: unknown, _p: ProductBarcodeQuery): ProductBarcodeQueryResult | null { return value as ProductBarcodeQueryResult | null; }
export const productStockResponse = (value: unknown, _p: ProductDetailsPageQuery): ProductWarehouseStockPage | null => value as ProductWarehouseStockPage | null;
export const productStockOverviewResponse = (value: unknown, _p: ProductStockOverviewQuery): ProductStockOverviewResult | null => value as ProductStockOverviewResult | null;
export function createProductFullPageHttpReader(options: HttpQueryOptions, details: readonly ('barcodes' | 'prices' | 'stock')[] = [], overview: { readonly stockOverview?: true; readonly classifiedImages?: true } = {}): ProductFullPageReadOnlyReader {
  if (!Array.isArray(details) || details.some(tab => !['barcodes', 'prices', 'stock'].includes(tab)) || new Set(details).size !== details.length) throw new TypeError('Explicit supported product read tabs are required.');
  const enabled = new Set(details);
  if(!overview||Object.getPrototypeOf(overview)!==Object.prototype||Object.keys(overview).some(key=>key!=='stockOverview'&&key!=='classifiedImages')||Object.hasOwn(overview,'stockOverview')&&overview.stockOverview!==true||Object.hasOwn(overview,'classifiedImages')&&overview.classifiedImages!==true||overview.stockOverview&&!enabled.has('stock'))throw new TypeError('Explicit supported product read options are required.');
  const overviewEnabled=overview.stockOverview===true,classifiedEnabled=overview.classifiedImages===true;
  const captured = Object.freeze({ ...options });
  const http = createHttpJsonQuery(captured);
  let pending: Promise<ProductReadOnlyReader> | null = null;
  const reader = () => pending ??= import('../transport/index.ts').then(module => module.createProductHttpReader(captured)).catch(error => { pending = null; throw error; });
  const media = () => createProductEditorMediaHttpReader(captured);
  const existing = existingProductFullPageReader({ readProductBasics: async read => (await reader()).readProductBasics(read),
    readProductSpecifications: async read => (await reader()).readProductSpecifications(read),
    readProductImages: async read => (await reader()).readProductImages(read), readProductImage: async read => (await reader()).readProductImage(read) });
  return Object.freeze({ ...existing,
    ...(classifiedEnabled?{images:{read:async read=>(await reader()).readProductImages(read),readImage:async read=>(await reader()).readProductImage(read),classified:{readSpecifications:async read=>(await reader()).readProductSpecifications(read),media:{readImages:async read=>media().readImages(read),readOriginal:async read=>media().readOriginal(read)}}}}:{}),
    ...(enabled.has('prices') ? { prices: { read: read => http.post('/products/prices/query', { productId: read.parameters.productId }, read.signal, value => productPricesResponse(value, read.parameters)) } } : {}),
    ...(enabled.has('barcodes') ? { barcodes: { read: read => {
      const parameters = parseProductBarcodeQuery({ productId: read.parameters.productId, page: read.parameters.page, pageSize: read.parameters.pageSize,
        ...(Object.hasOwn(read.parameters, 'view') ? { view: read.parameters.view } : {}), ...(Object.hasOwn(read.parameters, 'skuId') ? { skuId: read.parameters.skuId } : {}) });
      return http.post('/products/barcodes/query', parameters, read.signal, value => productBarcodesResponse(value, parameters));
    } } } : {}),
    ...(enabled.has('stock') ? { stock: { read: read => {
      const parameters = parseProductDetailsPageQuery({ productId: read.parameters.productId, page: read.parameters.page, pageSize: read.parameters.pageSize });
      return http.post('/products/stock/query', parameters, read.signal, value => productStockResponse(value, parameters));
    }, ...(overviewEnabled?{readOverview:(read:QueryRead<ProductStockOverviewQuery>)=>{
      const parameters=parseProductStockOverviewQuery({productId:read.parameters.productId,warehouseMode:read.parameters.warehouseMode});
      return http.post('/products/stock-overview/query',parameters,read.signal,value=>productStockOverviewResponse(value,parameters));
    }}:{}) } } : {}),
  } satisfies ProductFullPageReadOnlyReader);
}
export function canViewProductSupplier(identity: Pick<ReadIdentity, 'role'> | undefined): boolean {
  return identity?.role !== 'SALESPERSON';
}

export function inventoryFilterWithoutSupplier(filter: InventoryFilter, visible: boolean): InventoryFilter {
  return visible || filter.suppliers.length === 0 ? filter : { ...filter, suppliers: [] };
}

export function inventoryParametersWithoutSupplier(parameters: InventoryParameters, visible: boolean): InventoryParameters {
  const filter = inventoryFilterWithoutSupplier(parameters.filter, visible);
  return filter === parameters.filter ? parameters : { ...parameters, filter };
}

export function canViewProductYear(identity: Pick<ReadIdentity, 'role'> | undefined): boolean {
  return identity?.role !== 'SALESPERSON';
}
export function canViewConfidentialProductPrices(identity: Pick<ReadIdentity, 'role'> | undefined): boolean {
  return identity?.role !== 'SALESPERSON';
}
export function productRequiredFeedback(draft: ProductEditorDraft | undefined, error: unknown): string | null {
  if (!(error instanceof DomainError) || ![
    'INVALID_PRODUCT_MAINTENANCE', 'PRODUCT_REQUIRED_FIELDS', 'PRODUCT_SCHEME_REQUIRED',
    'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED', 'PRODUCT_SPEC_REQUIRED', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_MAINTENANCE_TOO_LARGE',
    'BARCODE_CONFLICT', 'INVALID_PRODUCT_MEDIA_COMMAND',
  ].includes(error.code)) return null;
  if (error.code === 'PRODUCT_SYSTEM_ITEM_CODE_REQUIRED') return '请手工填写系统货号，不能以款号代填或清空已有货号。';
  if (!draft || (draft.action !== 'CREATE' && draft.action !== 'EDIT') || !('values' in draft)) return '商品资料不符合要求，请检查后重试。';
  const v = draft.values, missing: string[] = [];
  const blank = (value: unknown) => typeof value !== 'string' || value.trim().length === 0;
  if (blank(v.productCode)) missing.push('款号');
  if (blank(v.name)) missing.push('商品名称');
  if (blank(v.categoryId)) missing.push('商品分类');
  if (draft.action === 'CREATE') {
    if (blank(v.systemItemCode)) missing.push('系统货号');
    if (v.year === null) missing.push('年份');
    if (v.supplierId === null) missing.push('供应商');
  }
  if (blank(v.sizeGroupId)) missing.push('尺码组（规格页）');
  if (missing.length) return `请补全必填资料：${missing.join('、')}。`;
  if (draft.action === 'CREATE' && !/^[A-Za-z0-9_-]+$/.test(v.productCode)) return '款号只能使用英文字母、数字、下划线或短横线。';
  if (draft.action === 'CREATE' && v.seasonIds === null) return '请确认季节选择（可以不选，但不能留空状态）。';
  if (error.code === 'PRODUCT_MAINTENANCE_TOO_LARGE') return '商品规格或条码数量超过单次上限，请分批处理。';
  if (error.code === 'PRODUCT_SPEC_CONFLICT') return '颜色、版型、尺码组合有重复，请检查规格页。';
  if (error.code === 'BARCODE_CONFLICT') return '条码重复，请检查条码页。';
  return '商品资料不符合保存要求，请检查字段格式、规格、条码和价格。';
}
export type ProductMaintenanceCommand = ProductMaintenanceCommandV2 | ProductMaintenanceMediaCommandV2;
export type ProductMaintenanceDetail = ProductMaintenanceDetailV2;
export type ProductWriteValues = ProductWriteValuesV2;
export interface ProductMaintenanceReader { readonly contractVersion?: 2; readDetail(read: QueryRead<{ readonly productId: string }>): Promise<ProductMaintenanceDetail>; readCandidates(read: QueryRead<ProductMaintenanceCandidateQuery>): Promise<ProductMaintenanceCandidatePage> }
export interface ProductEditorCapability {
  readonly loadStyles: () => Promise<unknown>; readonly reader: ProductMaintenanceReader; readonly client: ProductMaintenanceClient; readonly newRequestKey: () => string;
  readonly allowedActions: readonly ProductMaintenanceCommand['action'][]; readonly onRecoveryRequired: (command: ProductMaintenanceCommand, identity: ReadIdentity) => void;
  readonly recovery?: { readonly read: (identity: ReadIdentity, productId: string | null) => ProductMaintenanceCommand | null; readonly resolved: (identity: ReadIdentity, requestKey: string) => void };
  readonly productReader: ProductReadOnlyReader; readonly dictionaryReader: Pick<DictionaryBrowserReader, 'readSizeGroups'>;
  readonly barcodeSchemeReader?: Pick<DictionaryBrowserReader, 'readBarcodeScheme'>; readonly categoryReader?: Pick<CatalogueSettingsBrowserReader, 'readCategories'>;
  readonly stock?: ProductFullPageReadOnlyReader['stock']; readonly media?: ProductEditorMediaReader; readonly mediaUpload?: ProductMediaUploader;
  readonly catalogueMaintenance?: { readonly colors?: CatalogueMaintenanceCapability; readonly fits?: CatalogueMaintenanceCapability };
}
export interface ProductEditorProps { readonly initialTab?: 'stock'; readonly onOpenInventory?: (product: Selection) => Promise<boolean>; readonly parent: ReadScope; readonly productId: string | null; readonly capability: ProductEditorCapability; readonly onAccessFailure: (error: HttpQueryError) => void; readonly onCanLeaveChange: (guard: (() => boolean) | null) => void; readonly onClose: () => void; readonly onSaved: (productId: string) => void }
type WithoutKey<T> = T extends unknown ? Omit<T, 'requestKey'> : never;
type WithEditorValues<T> = T extends { readonly values: unknown } ? Omit<T, 'values'> & { readonly values: ProductWriteValues } : T;
export type ProductEditorDraft = WithEditorValues<WithoutKey<ProductMaintenanceCommand>>;
export interface ProductMaintenanceReceipt { readonly requestKey: string; readonly action: ProductMaintenanceCommand['action']; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: ProductMaintenanceResult }
export type ProductMaintenanceErrorKind = MaintenanceErrorKind;
const PROD_ERR: Readonly<Record<string, string>> = { PRODUCT_EDIT_CONTRACT_UPGRADE_REQUIRED: '商品维护版本已更新，请重新打开页面。', PRODUCT_SEASON_UNKNOWN_RESET: '已确认的季节不能改回历史未知，请重新读取商品。', PRODUCT_SEASON_NOT_READY: '季节维护服务尚未就绪。', MAINTENANCE_PREPARE_NOT_READY: '商品维护服务尚未就绪。', PRODUCT_BARCODE_ITEM_CODE_REQUIRED: '缺少生成条码所需的原系统货号；可保留空码，不以完整存货编码替代。', PRODUCT_BARCODE_FIT_CODE_REQUIRED: '缺少有效数字版型编码，请核对版型资料。', PRODUCT_BARCODE_COLOR_CODE_REQUIRED: '缺少有效颜色编码，请核对颜色资料。', PRODUCT_BARCODE_SIZE_CODE_REQUIRED: '缺少有效尺码编码，请核对尺码资料。', PRODUCT_BARCODE_HISTORICAL_MAPPING_REQUIRED: '所选历史方案的来源映射尚未齐全，未生成条码。', PRODUCT_BARCODE_SOURCE_PRODUCT_REQUIRED: '缺少该商品来源默认条码原值，无法生成历史条码。', PRODUCT_BARCODE_HISTORICAL_COLOR_REQUIRED: '缺少所选历史方案的颜色编码映射。', PRODUCT_BARCODE_HISTORICAL_SIZE_REQUIRED: '缺少所选历史方案的尺码编码映射。', PRODUCT_BARCODE_SCHEME_NOT_READY: '所选条码方案无法生成，请核对方案资料。', PRODUCT_BARCODE_SKU_NOT_AVAILABLE: '所选规格不存在或已停用，请重新读取商品。', PRODUCT_BARCODE_MAIN_EXISTS: '所选规格已有主条码（含停用主码），不会替换或恢复。', BARCODE_CONFLICT: '条码已存在或绑定冲突，请核对已有SKU绑定。' };
const PROD_KIND: Readonly<Record<ProductMaintenanceErrorKind, string>> = { 'invalid-request': '商品请求未通过校验。', unauthenticated: '登录已失效。', forbidden: '无权执行当前操作。', 'not-found': '未找到商品或操作回执。', conflict: '商品版本或状态已改变。', network: '连接中断。', timeout: '请求超时。', aborted: '已停止等待请求。', 'malformed-response': '服务器返回无效。', server: '服务器暂未完成请求。' };
export class ProductMaintenanceError extends Error {
  readonly kind: ProductMaintenanceErrorKind; readonly code: string; readonly outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read'; readonly status: number | null;
  constructor(kind: ProductMaintenanceErrorKind, code: string, outcome: 'not-sent' | 'rejected' | 'uncertain' | 'read', status: number | null = null) { super(PROD_ERR[code] ?? PROD_KIND[kind]); this.name = kind === 'aborted' ? 'AbortError' : 'ProductMaintenanceError'; this.kind = kind; this.code = code; this.outcome = outcome; this.status = status; }
}
export interface ProductMaintenanceClient { readonly contractVersion?: 2; execute(command: ProductMaintenanceCommand, signal: AbortSignal): Promise<ProductMaintenanceResult>; receipt(command: ProductMaintenanceCommand, signal: AbortSignal): Promise<ProductMaintenanceReceipt> }
export interface ProductEditorOptions { readonly scope: ReadScope; readonly client: ProductMaintenanceClient; readonly newRequestKey: () => string; readonly originalCommand?: ProductMaintenanceCommand; readonly onAccessFailure: (error: ProductMaintenanceError) => void; readonly onRecoveryRequired: (command: ProductMaintenanceCommand, identity: ReadIdentity) => void }
export interface ProductEditorWriteState { readonly phase: 'idle' | 'submitting' | 'checking' | 'uncertain' | 'rejected' | 'committed' | 'disposed'; readonly command: ProductMaintenanceCommand | null; readonly result: ProductMaintenanceResult | null; readonly receipt: ProductMaintenanceReceipt | null; readonly recovery: 'unqueried' | 'absent' | 'failed' | 'found'; readonly error: ProductMaintenanceError | null }
export type ProductImageRole = 'MAIN' | 'WHITE_BACKGROUND' | 'HANG_TAG' | 'DETAIL' | 'COLOR';
export interface ProductEditorImage { readonly id: string; readonly version: number; readonly role: ProductImageRole | null; readonly colorId: string | null; readonly displayOrder: number; readonly mime: 'image/png' | 'image/jpeg' | 'image/webp'; readonly byteSize: string; readonly createdAt: string; readonly createdByAccountId: string | null; readonly thumbnailUrl: string | null; readonly thumbnailState: 'READY' | 'UNAVAILABLE' }
export interface ProductEditorImages { readonly productId: string; readonly version: number; readonly images: readonly ProductEditorImage[] }
export interface ProductEditorMediaReader { readImages(read: QueryRead<{ readonly productId: string }>): Promise<ProductEditorImages>; readOriginal(read: QueryRead<{ readonly productId: string; readonly imageId: string }>): Promise<{ readonly productId: string; readonly imageId: string; readonly url: string }> }
export type ProductMediaUploader = (input: { readonly file: File; readonly productId: string | null; readonly commandKey: string; readonly uploadKey: string; readonly signal: AbortSignal }) => Promise<{ readonly uploadId: string; readonly mime: 'image/png' | 'image/jpeg' | 'image/webp'; readonly byteSize: string; readonly expiresAt: string }>;
const record = (v: unknown, keys: readonly string[]) => exactRecord(v, keys, 'Invalid product response');
export const validateProductResult = (v: unknown, cmd: ProductMaintenanceCommand): ProductMaintenanceResult => validateMaintenanceMutationResult(v, 'PRODUCT', cmd, { message: 'Invalid product result' });
export const validateProductReceipt = (v: unknown, cmd: ProductMaintenanceCommand): ProductMaintenanceReceipt => validateMaintenanceCommandReceipt(v, cmd, raw => validateProductResult(raw, cmd), { message: 'Invalid product receipt' });

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_PRODUCT_MEDIA_COMMAND', 'INVALID_UPLOAD', 'INVALID_MEDIA_TYPE', 'INVALID_MEDIA_DIMENSIONS', 'INVALID_PRODUCT_MAINTENANCE', 'INVALID_PARTY_INPUT', 'INVALID_ID', 'INVALID_HTTP_INPUT', 'INVALID_REQUEST', 'INCOMPLETE_CATALOGUE_PRICE_INPUT', 'INVALID_CATALOGUE_PRICE_INPUT', 'MONEY_PRECISION', 'MONEY_OVERFLOW', 'PRODUCT_SCHEME_REQUIRED', 'PRODUCT_REQUIRED_FIELDS', 'PRODUCT_SPEC_REQUIRED', 'INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PRODUCT_NOT_FOUND', 'PRODUCT_IMAGE_NOT_FOUND'], 408: ['PRODUCT_READ_ABORTED'],
  409: ['MEDIA_SCOPE_MISMATCH', 'UPLOAD_EXPIRED', 'COLOR_IMAGE_CONFLICT', 'PRODUCT_EDIT_CONTRACT_UPGRADE_REQUIRED', 'PRODUCT_SEASON_UNKNOWN_RESET', 'VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'PRODUCT_DELETED', 'VERSION_STORAGE_OVERFLOW', 'INVALID_PRODUCT_STATE', 'IMMUTABLE_PRODUCT_CODE', 'IMMUTABLE_SKU_IDENTITY', 'IMMUTABLE_BARCODE_IDENTITY', 'PRODUCT_SPEC_CONFLICT', 'PRODUCT_CODE_CONFLICT', 'BARCODE_CONFLICT', 'PRODUCT_REFERENCE_UNAVAILABLE', 'PRODUCT_SIZE_GROUP_MISMATCH', 'PRODUCT_IN_USE', 'NO_PRODUCT_CHANGE', 'PRODUCT_SPEC_NOT_FOUND', 'PRODUCT_BARCODE_ITEM_CODE_REQUIRED', 'PRODUCT_BARCODE_FIT_CODE_REQUIRED', 'PRODUCT_BARCODE_COLOR_CODE_REQUIRED', 'PRODUCT_BARCODE_SIZE_CODE_REQUIRED', 'PRODUCT_BARCODE_HISTORICAL_MAPPING_REQUIRED', 'PRODUCT_BARCODE_SOURCE_PRODUCT_REQUIRED', 'PRODUCT_BARCODE_HISTORICAL_COLOR_REQUIRED', 'PRODUCT_BARCODE_HISTORICAL_SIZE_REQUIRED', 'PRODUCT_BARCODE_SCHEME_NOT_READY', 'PRODUCT_BARCODE_SKU_NOT_AVAILABLE', 'PRODUCT_BARCODE_MAIN_EXISTS'],
  413: ['BODY_TOO_LARGE', 'MEDIA_TOO_LARGE', 'PRODUCT_MAINTENANCE_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 500: ['INTERNAL_ERROR'], 503: ['PRODUCT_MEDIA_NOT_READY', 'PRODUCT_DELETE_NOT_READY', 'PRODUCT_SEASON_NOT_READY', 'MAINTENANCE_PREPARE_NOT_READY'],
};
const uploadCodes: Readonly<Record<number, readonly string[]>> = { 400: ['INVALID_HTTP_INPUT', 'INVALID_ID', 'INVALID_UPLOAD', 'INVALID_MEDIA_TYPE', 'INVALID_MEDIA_DIMENSIONS'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PRODUCT_NOT_FOUND'], 408: ['PRODUCT_READ_ABORTED'], 409: ['PRODUCT_DELETED', 'IDEMPOTENCY_CONFLICT', 'MEDIA_SCOPE_MISMATCH', 'UPLOAD_EXPIRED'], 413: ['BODY_TOO_LARGE', 'MEDIA_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'], 500: ['INTERNAL_ERROR'], 503: ['PRODUCT_MEDIA_NOT_READY'] };
const receiptCodes: Readonly<Record<number, readonly string[]>> = { 400: ['INVALID_HTTP_INPUT', 'INVALID_PARTY_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'] };

export const createProductMaintenanceHttpClientV2 = (options: HttpQueryOptions): ProductMaintenanceClient => productMaintenanceHttpClient(options).client;
export const createProductMediaUploadHttpClient = (options: HttpQueryOptions): ProductMediaUploader => productMaintenanceHttpClient(options).upload;
function productMaintenanceHttpClient(options: HttpQueryOptions): { readonly client: ProductMaintenanceClient; readonly upload: ProductMediaUploader } {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'product command', defaultMaxResponseBytes: 512 * 1024, maxMaxResponseBytes: 2 * 1024 * 1024, maxRequestBytes: 1_048_576,
    invalidInputCode: 'INVALID_PRODUCT_COMMAND_INPUT', abortedCode: 'PRODUCT_COMMAND_ABORTED', timeoutCode: 'PRODUCT_COMMAND_TIMEOUT', earlyAuthFail: true,
    commandCodes, receiptCodes, statusKind: s => s === 408 ? 'aborted' : defaultCommandStatusKind(s),
    createError: (k, c, o, s) => new ProductMaintenanceError(k, c, o, s), isError: (e): e is ProductMaintenanceError => e instanceof ProductMaintenanceError,
  });
  const parseOrig = (cmd: ProductMaintenanceCommand) => Object.hasOwn(cmd, 'imageChanges') ? parseProductMaintenanceMediaCommandV2(cmd) : parseProductMaintenanceCommandV2(cmd);
  const client = Object.freeze({
    contractVersion: 2 as const,
    async execute(cmd, signal) { const input = checked(() => parseOrig(cmd), true); return request('/products/v2/commands', signal, v => validateProductResult(v, input), input); },
    async receipt(cmd, signal) { const input = checked(() => parseOrig(cmd)); return request(`/products/receipts/${encodeURIComponent(input.requestKey)}`, signal, v => validateProductReceipt(v, input)); },
  } satisfies ProductMaintenanceClient);
  const upload: ProductMediaUploader = async input => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(input.file.type) || input.file.size === 0 || input.file.size > 8 * 1024 * 1024) throw new ProductMaintenanceError('invalid-request', 'INVALID_PRODUCT_MEDIA_FILE', 'not-sent');
    return request('/products/media/uploads', input.signal, v => {
      const row = record(v, ['uploadId', 'mime', 'byteSize', 'expiresAt']);
      if (!isLowercaseUuid(row.uploadId) || typeof row.byteSize !== 'string' || !/^\d+$/.test(row.byteSize) || !['image/png', 'image/jpeg', 'image/webp'].includes(row.mime as string) || typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt))) throw new TypeError('Invalid media upload response');
      return { uploadId: row.uploadId, mime: row.mime as 'image/png' | 'image/jpeg' | 'image/webp', byteSize: row.byteSize, expiresAt: row.expiresAt };
    }, undefined, { rawBody: input.file, headers: { Accept: 'application/json', 'Content-Type': input.file.type, 'x-command-key': input.commandKey, 'x-upload-key': input.uploadKey, ...(input.productId ? { 'x-product-id': input.productId } : {}) }, errorCodes: uploadCodes });
  };
  return { client, upload };
}
function detailFailure(): never { throw new HttpQueryError('malformed-response', 'INVALID_PRODUCT_MAINTENANCE_RESPONSE'); }
export function validateProductMaintenanceDetailV2(value: unknown, productId: string): ProductMaintenanceDetailV2 {
  try {
    const row = record(value, ['productId', 'version', 'deletedAt', 'values', 'skus', 'barcodes', 'references']);
    if (row.productId !== productId || (row.deletedAt !== null && (typeof row.deletedAt !== 'string' || !Number.isFinite(Date.parse(row.deletedAt))))) return detailFailure();
    const parsed = parseProductMaintenanceCommandV2({ action: 'EDIT', requestKey: 'validation-only', id: row.productId, expectedVersion: row.version, values: row.values, skus: row.skus, barcodes: row.barcodes });
    if (parsed.action !== 'EDIT' || !('values' in parsed) || parsed.skus.some(s => s.id === null || s.expectedVersion === null) || parsed.barcodes.some(b => b.id === null)) return detailFailure();
    const refs = record(row.references, ['categoryPath', 'supplier', 'seasons', 'sizeGroup', 'defaultBarcodeScheme']);
    if (!Array.isArray(refs.categoryPath) || !refs.categoryPath.length || !Array.isArray(refs.seasons)) return detailFailure();
    return value as ProductMaintenanceDetail;
  } catch { return detailFailure(); }
}
export function validateProductMaintenanceCandidates(value: unknown, query: ProductMaintenanceCandidateQuery): ProductMaintenanceCandidatePage {
  try {
    const row = record(value, ['kind', 'page', 'pageSize', 'total', 'items']);
    if (row.kind !== query.kind || row.page !== query.page || row.pageSize !== query.pageSize || typeof row.total !== 'number' || !Number.isSafeInteger(row.total) || row.total < 0 || !Array.isArray(row.items)) return detailFailure();
    return value as ProductMaintenanceCandidatePage;
  } catch { return detailFailure(); }
}
export function createProductMaintenanceHttpReaderV2(options: HttpQueryOptions): ProductMaintenanceReader {
  const http = createHttpJsonQuery(options);
  return Object.freeze({
    contractVersion: 2,
    readDetail: read => http.post('/products/maintenance/v2/detail/query', { productId: read.parameters.productId }, read.signal, v => validateProductMaintenanceDetailV2(v, read.parameters.productId)),
    readCandidates: read => { const q = parseProductMaintenanceCandidates({ ...read.parameters }); return http.post('/products/maintenance/candidates/query', q, read.signal, v => validateProductMaintenanceCandidates(v, q)); },
  } satisfies ProductMaintenanceReader);
}
function mediaFailure(): never { throw new HttpQueryError('malformed-response', 'INVALID_PRODUCT_MEDIA_RESPONSE'); }
function controlledMediaUrl(value: unknown, options: Pick<HttpQueryOptions, 'origin' | 'basePath'>, productId: string, imageId: string, variant: 'thumbnail' | 'original'): string {
  if (typeof value !== 'string') return mediaFailure();
  const url = new URL(value), prefix = `${options.basePath.replace(/\/$/, '')}/products/media/${productId}/${imageId}/`;
  if (url.protocol !== 'https:' || url.origin !== options.origin || url.username || url.password || url.search || url.hash || url.href !== value || !url.pathname.startsWith(prefix)) return mediaFailure();
  const parts = url.pathname.slice(prefix.length).split('/');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0] ?? '') || parts[1] !== variant) return mediaFailure();
  return value;
}
export function validateProductEditorImages(value: unknown, productId: string, options: Pick<HttpQueryOptions, 'origin' | 'basePath'>): ProductEditorImages {
  try {
    entityId('product', productId);
    const root = record(value, ['productId', 'version', 'images']);
    if (root.productId !== productId || !isSafeVersion(root.version) || !Array.isArray(root.images)) return mediaFailure();
    for (const item of root.images) {
      const row = record(item, ['id', 'version', 'role', 'colorId', 'displayOrder', 'mime', 'byteSize', 'createdAt', 'createdByAccountId', 'thumbnailUrl', 'thumbnailState']);
      if (!isLowercaseUuid(row.id) || !isSafeVersion(row.version)) return mediaFailure();
      if (row.thumbnailState === 'READY') controlledMediaUrl(row.thumbnailUrl, options, productId, row.id, 'thumbnail');
      else if (row.thumbnailState !== 'UNAVAILABLE' || row.thumbnailUrl !== null) return mediaFailure();
    }
    return value as ProductEditorImages;
  } catch { return mediaFailure(); }
}
export function createProductEditorMediaHttpReader(options: HttpQueryOptions): ProductEditorMediaReader {
  const http = createHttpJsonQuery(options), mediaOptions = Object.freeze({ origin: options.origin, basePath: options.basePath });
  return Object.freeze({
    readImages: read => { entityId('product', read.parameters.productId); return http.post('/products/maintenance/images/query', { productId: read.parameters.productId }, read.signal, v => validateProductEditorImages(v, read.parameters.productId, mediaOptions)); },
    readOriginal: read => {
      const { productId, imageId } = read.parameters; entityId('product', productId);
      if (!isLowercaseUuid(imageId)) throw new HttpQueryError('invalid-request', 'INVALID_PRODUCT_IMAGE_ID');
      return http.post('/products/image/query', { productId, imageId }, read.signal, v => {
        try { const row = record(v, ['productId', 'imageId', 'url']); if (row.productId !== productId || row.imageId !== imageId) return mediaFailure(); return { productId, imageId, url: controlledMediaUrl(row.url, mediaOptions, productId, imageId, 'original') }; } catch { return mediaFailure(); }
      });
    },
  } satisfies ProductEditorMediaReader);
}
const initial = (): ProductEditorWriteState => Object.freeze({ phase: 'idle', command: null, result: null, receipt: null, recovery: 'unqueried', error: null });
export class ProductEditorController {
  readonly #options: ProductEditorOptions; readonly #listeners = new Set<() => void>();
  #state = initial(); #sequence = 0; #preparedKey: string | null = null; readonly #abort = () => this.dispose();
  constructor(options: ProductEditorOptions) {
    if (typeof options.newRequestKey !== 'function' || typeof options.onRecoveryRequired !== 'function' || typeof options.onAccessFailure !== 'function') throw new TypeError('Explicit product editor session owners are required.');
    if (options.originalCommand !== undefined) {
      const cmd = snapshotQueryParameters(options.originalCommand);
      (Object.hasOwn(cmd, 'imageChanges') ? parseProductMaintenanceMediaCommandV2 : parseProductMaintenanceCommandV2)(cmd);
      if ((cmd.action === 'CREATE' ? null : cmd.id) !== options.scope.entityId) throw new TypeError('Original product command does not match this editor target.');
      this.#state = Object.freeze({ ...initial(), phase: 'uncertain', command: cmd });
    }
    this.#options = options; options.scope.signal.addEventListener('abort', this.#abort, { once: true }); if (!options.scope.active) this.dispose();
  }
  getSnapshot = () => this.#state;
  subscribe = (l: () => void) => { this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  #publish(s: ProductEditorWriteState) { this.#state = Object.freeze(s); for (const l of [...this.#listeners]) try { l(); } catch {} }
  #active(seq: number) { return this.#options.scope.active && this.#state.phase !== 'disposed' && seq === this.#sequence; }
  reserveRequestKey(): string { if (!this.#options.scope.active || !['idle', 'rejected'].includes(this.#state.phase)) throw new Error('当前商品操作尚未完成。'); return this.#preparedKey ??= this.#options.newRequestKey(); }
  async submit(draft: ProductEditorDraft): Promise<void> {
    if (!this.#options.scope.active || !['idle', 'rejected'].includes(this.#state.phase)) throw new Error('当前商品操作尚未完成，请先查回原请求结果。');
    const hasImg = Object.hasOwn(draft, 'imageChanges'), parse = hasImg ? parseProductMaintenanceMediaCommandV2 : parseProductMaintenanceCommandV2;
    await this.#execute(snapshotQueryParameters(parse({ ...draft, requestKey: hasImg ? (this.#preparedKey ?? this.#options.newRequestKey()) : this.#options.newRequestKey() })));
  }
  async retryOriginal(): Promise<void> { if (this.#state.phase !== 'uncertain' || !this.#state.command || !this.#options.scope.active) throw new Error('当前没有可按原请求恢复的商品操作。'); await this.#execute(this.#state.command); }
  async #execute(cmd: ProductMaintenanceCommand): Promise<void> {
    const seq = ++this.#sequence; this.#publish({ ...initial(), phase: 'submitting', command: cmd });
    try { const res = await this.#options.client.execute(cmd, this.#options.scope.signal); if (!this.#active(seq)) return; this.#checkResult(res, cmd); this.#publish({ ...this.#state, phase: 'committed', result: res, error: null }); }
    catch (e) { if (this.#active(seq)) this.#fail(e, false); }
  }
  async recover(): Promise<void> {
    if (this.#state.phase !== 'uncertain' || !this.#state.command || !this.#options.scope.active) throw new Error('当前没有待查回的商品操作。');
    const cmd = this.#state.command, seq = ++this.#sequence; this.#publish({ ...this.#state, phase: 'checking', error: null });
    try {
      const r = await this.#options.client.receipt(cmd, this.#options.scope.signal); if (!this.#active(seq)) return;
      if (r.requestKey !== cmd.requestKey || r.action !== cmd.action || r.status !== 'COMMITTED') throw new ProductMaintenanceError('malformed-response', 'INVALID_PRODUCT_RECEIPT', 'read');
      this.#checkResult(r.result, cmd); this.#publish({ ...this.#state, phase: 'committed', result: r.result, receipt: r, recovery: 'found', error: null });
    } catch (e) { if (this.#active(seq)) this.#fail(e, true); }
  }
  #checkResult(res: ProductMaintenanceResult, cmd: ProductMaintenanceCommand) { if (res.kind !== 'PRODUCT' || res.version !== (cmd.action === 'CREATE' ? 1 : cmd.expectedVersion + 1) || (cmd.action !== 'CREATE' && res.targetId !== cmd.id)) throw new ProductMaintenanceError('malformed-response', 'INVALID_PRODUCT_RESULT', 'uncertain'); }
  #fail(raw: unknown, read: boolean) {
    const err = raw instanceof ProductMaintenanceError ? raw : new ProductMaintenanceError('network', 'PRODUCT_OUTCOME_UNKNOWN', read ? 'read' : 'uncertain');
    this.#publish({ ...this.#state, phase: read || err.outcome === 'uncertain' ? 'uncertain' : 'rejected', error: err, recovery: read ? (err.kind === 'not-found' && err.code === 'RECEIPT_NOT_FOUND' ? 'absent' : 'failed') : this.#state.recovery });
    if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { this.dispose(); this.#options.onAccessFailure(err); }
  }
  resetAfterReload(productId: string, version: number) { if (this.#state.phase !== 'committed' || !this.#state.result || productId !== this.#state.result.targetId || !Number.isSafeInteger(version) || version > 2147483647 || version < this.#state.result.version) throw new Error('请先读取已保存的商品版本。'); this.#preparedKey = null; this.#publish(initial()); }
  dispose() {
    if (this.#state.phase === 'disposed') return;
    const pending = ['submitting', 'checking', 'uncertain'].includes(this.#state.phase) ? this.#state.command : null;
    ++this.#sequence; this.#options.scope.signal.removeEventListener('abort', this.#abort);
    this.#publish({ ...initial(), phase: 'disposed' }); this.#listeners.clear();
    if (pending) this.#options.onRecoveryRequired(pending, this.#options.scope.identity);
  }
}
export interface ProductSpecSelection { readonly colors: readonly string[]; readonly fits: readonly string[] }
export function actualSpecSelection(skus: readonly ProductSkuInput[]): ProductSpecSelection { const active = skus.filter(s => s.enabled); return { colors: [...new Set(active.map(s => s.colorId))], fits: [...new Set(active.map(s => s.fitId))] }; }
export function hasUnresolvedSpecSelection(sel: ProductSpecSelection, skus: readonly ProductSkuInput[]): boolean { const a = actualSpecSelection(skus); return sel.colors.some(id => !a.colors.includes(id)) || sel.fits.some(id => !a.fits.includes(id)); }
export function guardedProductManagementReader(scope: ReadScope, reader: ProductManagementReader, onAccessFailure: (error: HttpQueryError) => void): ProductManagementReader {
  async function run<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    if (!scope.active || signal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    try { return await work(); }
    catch (error) {
      if (scope.active && !signal.aborted && error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) {
        scope.dispose();
        try { onAccessFailure(error); } catch { /* Identity cleanup cannot be undone by a host callback. */ }
      }
      throw error;
    }
  }
  return { readList: read => run(read.signal, () => reader.readList(read)),
    readCandidates: read => run(read.signal, () => reader.readCandidates(read)) };
}
export function createProductManagementQuery(scope: ReadScope, reader: ProductManagementReader) {
  return new LatestQuery<ProductManagementListQuery, ProductManagementListPage>({ scope, execute: read => reader.readList(read) });
}
export function checkedProductManagementResponse(value: unknown, _parameters: ProductManagementListQuery): ProductManagementListPage {
  return value as ProductManagementListPage;
}
export function checkedProductManagementCandidates(value: unknown, _parameters: ProductManagementCandidateQuery): ProductManagementCandidatePage {
  return value as ProductManagementCandidatePage;
}
