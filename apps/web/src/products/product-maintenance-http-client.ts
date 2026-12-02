import type { ProductMaintenanceDetail as ProductMaintenanceDetailV1, ProductMaintenanceDetailV2 } from '../../../../packages/application/src/product-maintenance-ports.ts';
import { parseProductMaintenanceCommand, parseProductMaintenanceCommandV2, parseProductMaintenanceMediaCommandV2 } from '../../../../packages/application/src/product-maintenance-validation.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import type { ProductEditorMediaReader, ProductEditorImages, ProductMaintenanceReader, ProductMaintenanceDetail, ProductMaintenanceCandidatePage, ProductMaintenanceCandidateQuery } from './product-editor-contracts.ts';
import { parseProductMaintenanceCandidates } from '../../../../packages/application/src/product-maintenance-validation.ts';
import { ProductMaintenanceError, type ProductMaintenanceClient, type ProductMaintenanceCommand, type ProductMaintenanceResult, type ProductMaintenanceReceipt, type ProductMediaUploader } from './product-editor-contracts.ts';
const PRODUCT_COMMAND_MAX_REQUEST_BYTES = 1_048_576;
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError('Invalid product response');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) throw new TypeError('Invalid product response');
  return row;
}
export function validateProductResult(value: unknown, command: ProductMaintenanceCommand): ProductMaintenanceResult {
  const row = record(value, ['operationId','kind','targetId','version']);
  if (row.kind !== 'PRODUCT' || typeof row.operationId !== 'string' || typeof row.targetId !== 'string'
    || row.version !== (command.action === 'CREATE' ? 1 : command.expectedVersion + 1) || command.action !== 'CREATE' && row.targetId !== command.id) throw new TypeError('Invalid product result');
  return { operationId: entityId('operation', row.operationId), kind: 'PRODUCT', targetId: entityId('product', row.targetId), version: row.version as number };
}
export function validateProductReceipt(value: unknown, command: ProductMaintenanceCommand): ProductMaintenanceReceipt {
  const row = record(value, ['requestKey','action','status','completedAt','result']);
  if (row.requestKey !== command.requestKey || row.action !== command.action || row.status !== 'COMMITTED' || typeof row.completedAt !== 'string'
    || !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.completedAt) || !Number.isFinite(Date.parse(row.completedAt))) throw new TypeError('Invalid product receipt');
  return { requestKey: command.requestKey, action: command.action, status: 'COMMITTED', completedAt: row.completedAt, result: validateProductResult(row.result, command) };
}
import { createCommandHttpTransport, defaultCommandStatusKind } from '../transport/http-command.ts';

const commandCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_PRODUCT_MEDIA_COMMAND','INVALID_UPLOAD','INVALID_MEDIA_TYPE','INVALID_MEDIA_DIMENSIONS','INVALID_PRODUCT_MAINTENANCE','INVALID_PARTY_INPUT','INVALID_ID','INVALID_HTTP_INPUT','INVALID_REQUEST','INCOMPLETE_CATALOGUE_PRICE_INPUT','INVALID_CATALOGUE_PRICE_INPUT','MONEY_PRECISION','MONEY_OVERFLOW','PRODUCT_SCHEME_REQUIRED','PRODUCT_REQUIRED_FIELDS','PRODUCT_SPEC_REQUIRED','INVALID_JSON'],
  401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['PRODUCT_NOT_FOUND','PRODUCT_IMAGE_NOT_FOUND'],
  408:['PRODUCT_READ_ABORTED'],
  409: ['MEDIA_SCOPE_MISMATCH','UPLOAD_EXPIRED','COLOR_IMAGE_CONFLICT','PRODUCT_EDIT_CONTRACT_UPGRADE_REQUIRED','PRODUCT_SEASON_UNKNOWN_RESET','VERSION_CONFLICT','IDEMPOTENCY_CONFLICT','PRODUCT_DELETED','VERSION_STORAGE_OVERFLOW','INVALID_PRODUCT_STATE','IMMUTABLE_PRODUCT_CODE','IMMUTABLE_SKU_IDENTITY','IMMUTABLE_BARCODE_IDENTITY','PRODUCT_SPEC_CONFLICT','PRODUCT_CODE_CONFLICT','BARCODE_CONFLICT','PRODUCT_REFERENCE_UNAVAILABLE','PRODUCT_SIZE_GROUP_MISMATCH','PRODUCT_IN_USE','NO_PRODUCT_CHANGE','PRODUCT_SPEC_NOT_FOUND','PRODUCT_BARCODE_ITEM_CODE_REQUIRED','PRODUCT_BARCODE_FIT_CODE_REQUIRED','PRODUCT_BARCODE_COLOR_CODE_REQUIRED','PRODUCT_BARCODE_SIZE_CODE_REQUIRED','PRODUCT_BARCODE_HISTORICAL_MAPPING_REQUIRED','PRODUCT_BARCODE_SOURCE_PRODUCT_REQUIRED','PRODUCT_BARCODE_HISTORICAL_COLOR_REQUIRED','PRODUCT_BARCODE_HISTORICAL_SIZE_REQUIRED','PRODUCT_BARCODE_SCHEME_NOT_READY','PRODUCT_BARCODE_SKU_NOT_AVAILABLE','PRODUCT_BARCODE_MAIN_EXISTS'],
  413: ['BODY_TOO_LARGE','MEDIA_TOO_LARGE','PRODUCT_MAINTENANCE_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  500: ['INTERNAL_ERROR'], 503: ['PRODUCT_MEDIA_NOT_READY','PRODUCT_DELETE_NOT_READY','PRODUCT_SEASON_NOT_READY','MAINTENANCE_PREPARE_NOT_READY'],
};
const uploadCodes:Readonly<Record<number,readonly string[]>>={400:['INVALID_HTTP_INPUT','INVALID_ID','INVALID_UPLOAD','INVALID_MEDIA_TYPE','INVALID_MEDIA_DIMENSIONS'],401:['UNAUTHENTICATED'],403:['FORBIDDEN'],404:['PRODUCT_NOT_FOUND'],408:['PRODUCT_READ_ABORTED'],409:['PRODUCT_DELETED','IDEMPOTENCY_CONFLICT','MEDIA_SCOPE_MISMATCH','UPLOAD_EXPIRED'],413:['BODY_TOO_LARGE','MEDIA_TOO_LARGE'],415:['UNSUPPORTED_MEDIA_TYPE'],500:['INTERNAL_ERROR'],503:['PRODUCT_MEDIA_NOT_READY']};
const receiptCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_HTTP_INPUT','INVALID_PARTY_INPUT'], 401: ['UNAUTHENTICATED'], 403: ['FORBIDDEN'], 404: ['RECEIPT_NOT_FOUND'], 500: ['INTERNAL_ERROR'],
};

export function createProductMaintenanceHttpClient(options: HttpQueryOptions): ProductMaintenanceClient { return productMaintenanceHttpClient(options, 1).client; }
export function createProductMaintenanceHttpClientV2(options: HttpQueryOptions): ProductMaintenanceClient { return productMaintenanceHttpClient(options, 2).client; }
export function createProductMediaUploadHttpClient(options:HttpQueryOptions):ProductMediaUploader{return productMaintenanceHttpClient(options,2).upload;}
function productMaintenanceHttpClient(options: HttpQueryOptions, contractVersion: 1 | 2): {readonly client:ProductMaintenanceClient;readonly upload:ProductMediaUploader} {
  const { checked, request } = createCommandHttpTransport(options, {
    label: 'product command',
    defaultMaxResponseBytes: 512 * 1024,
    maxMaxResponseBytes: 2 * 1024 * 1024,
    maxRequestBytes: PRODUCT_COMMAND_MAX_REQUEST_BYTES,
    invalidInputCode: 'INVALID_PRODUCT_COMMAND_INPUT',
    abortedCode: 'PRODUCT_COMMAND_ABORTED',
    timeoutCode: 'PRODUCT_COMMAND_TIMEOUT',
    earlyAuthFail: true,
    commandCodes,
    receiptCodes,
    statusKind: status => status === 408 ? 'aborted' : defaultCommandStatusKind(status),
    createError: (kind, code, outcome, status) => new ProductMaintenanceError(kind, code, outcome, status),
    isError: (error): error is ProductMaintenanceError => error instanceof ProductMaintenanceError,
  });
  const commandVersion = (command: ProductMaintenanceCommand) => 'values' in command ? (Object.hasOwn(command.values, 'seasonIds') ? 2 : 1) : contractVersion;
  const parseOriginal = (command: ProductMaintenanceCommand) => commandVersion(command) === 2 ? (Object.hasOwn(command,'imageChanges')?parseProductMaintenanceMediaCommandV2(command):parseProductMaintenanceCommandV2(command)) : parseProductMaintenanceCommand(command);
  const client=Object.freeze({
    contractVersion,
    async execute(command, signal) {
      const input = checked(() => { if (contractVersion === 1 && commandVersion(command) === 2) throw new TypeError('V2 capability required'); return parseOriginal(command); }, true);
      const version = commandVersion(input);
      return request(version === 2 ? '/products/v2/commands' : '/products/commands', signal, value => validateProductResult(value, input), input);
    },
    async receipt(command, signal) {
      const input = checked(() => parseOriginal(command));
      return request(`/products/receipts/${encodeURIComponent(input.requestKey)}`, signal, value => validateProductReceipt(value, input));
    },
  } satisfies ProductMaintenanceClient);
  const upload:ProductMediaUploader=async input=>{
    if(!['image/png','image/jpeg','image/webp'].includes(input.file.type)||input.file.size===0||input.file.size>8*1024*1024)throw new ProductMaintenanceError('invalid-request','INVALID_PRODUCT_MEDIA_FILE','not-sent');
    return request('/products/media/uploads',input.signal,value=>{
      const row=record(value,['uploadId','mime','byteSize','expiresAt']);
      if(typeof row.uploadId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.uploadId)||typeof row.byteSize!=='string'||!/^\d+$/.test(row.byteSize)||!['image/png','image/jpeg','image/webp'].includes(row.mime as string)||typeof row.expiresAt!=='string'||!Number.isFinite(Date.parse(row.expiresAt)))throw new TypeError('Invalid media upload response');
      return {uploadId:row.uploadId,mime:row.mime as 'image/png'|'image/jpeg'|'image/webp',byteSize:row.byteSize,expiresAt:row.expiresAt};
    },undefined,{rawBody:input.file,headers:{Accept:'application/json','Content-Type':input.file.type,'x-command-key':input.commandKey,'x-upload-key':input.uploadKey,...(input.productId?{'x-product-id':input.productId}:{})},errorCodes:uploadCodes});
  };
  return {client,upload};
}

function detailFailure(): never { throw new HttpQueryError('malformed-response','INVALID_PRODUCT_MAINTENANCE_RESPONSE'); }
export function validateProductMaintenanceDetail(value: unknown, productId: string): ProductMaintenanceDetailV1 { return validateProductDetail(value, productId, 1) as ProductMaintenanceDetailV1; }
export function validateProductMaintenanceDetailV2(value: unknown, productId: string): ProductMaintenanceDetailV2 { return validateProductDetail(value, productId, 2) as ProductMaintenanceDetailV2; }
function validateProductDetail(value: unknown, productId: string, contractVersion: 1 | 2): ProductMaintenanceDetail {
  try {
    const row=record(value,['productId','version','deletedAt','values','skus','barcodes','references']);
    if(row.productId!==productId || row.deletedAt!==null && (typeof row.deletedAt!=='string' || !Number.isFinite(Date.parse(row.deletedAt)))) return detailFailure();
    const parsed=(contractVersion === 2 ? parseProductMaintenanceCommandV2 : parseProductMaintenanceCommand)({action:'EDIT',requestKey:'validation-only',id:row.productId,expectedVersion:row.version,values:row.values,skus:row.skus,barcodes:row.barcodes});
    if(parsed.action!=='EDIT' || !('values' in parsed) || parsed.skus.some(s=>s.id===null||s.expectedVersion===null) || parsed.barcodes.some(b=>b.id===null)) return detailFailure();
    const refs=record(row.references,['categoryPath','supplier',contractVersion === 2 ? 'seasons' : 'season','sizeGroup','defaultBarcodeScheme']);
    const ref=(value:unknown,extra:readonly string[]=[])=>{const r=record(value,['id','name',...extra]);if(typeof r.id!=='string'||typeof r.name!=='string'||!r.name.trim())throw Error();entityId('product',r.id);return r;};
    if(!Array.isArray(refs.categoryPath)||!refs.categoryPath.length)return detailFailure();
    const categoryIds=refs.categoryPath.map(x=>ref(x).id);
    if(new Set(categoryIds).size!==categoryIds.length || categoryIds.at(-1)!==parsed.values.categoryId || ref(refs.sizeGroup).id!==parsed.values.sizeGroupId)return detailFailure();
    if(refs.supplier===null?parsed.values.supplierId!==null:ref(refs.supplier,['enabled']).id!==parsed.values.supplierId||typeof (refs.supplier as {enabled:unknown}).enabled!=='boolean')return detailFailure();
    if ('seasonIds' in parsed.values) {
      if (!Array.isArray(refs.seasons)) return detailFailure();
      const expected = new Set(parsed.values.seasonIds ?? []), actual = refs.seasons.map(value => ref(value).id);
      if (actual.length !== expected.size || new Set(actual).size !== actual.length || actual.some(id => typeof id !== 'string' || !expected.has(id))) return detailFailure();
    } else if(refs.season===null?parsed.values.seasonId!==null:ref(refs.season).id!==parsed.values.seasonId)return detailFailure();
    if(refs.defaultBarcodeScheme===null){if(parsed.values.defaultBarcodeSchemeId!==null)return detailFailure();}
    else{const r=ref(refs.defaultBarcodeScheme,['ruleVersion','status']);if(r.id!==parsed.values.defaultBarcodeSchemeId||typeof r.ruleVersion!=='string'||!r.ruleVersion.trim()||!['CURRENT','HISTORICAL'].includes(r.status as string))return detailFailure();}
    return value as ProductMaintenanceDetail;
  }catch{return detailFailure();}
}
export function validateProductMaintenanceCandidates(value:unknown, query:ProductMaintenanceCandidateQuery):ProductMaintenanceCandidatePage {
  try{
    const row=record(value,['kind','page','pageSize','total','items']);
    if(row.kind!==query.kind||row.page!==query.page||row.pageSize!==query.pageSize||typeof row.total!=='number'||!Number.isSafeInteger(row.total)||row.total<0||!Array.isArray(row.items)||row.items.length!==Math.min(query.pageSize,Math.max(0,row.total-(query.page-1)*query.pageSize)))return detailFailure();
    const ids=new Set<string>();
    for(const value of row.items){const item=record(value,['id','name','code','parentId','version']);if(typeof item.id!=='string'||!item.id.length||typeof item.name!=='string'||!item.name.trim()||ids.has(item.id)||item.code!==null&&typeof item.code!=='string'||item.version!==null&&(typeof item.version!=='number'||!Number.isSafeInteger(item.version)||item.version<1))return detailFailure();ids.add(item.id);
      if(!['years','thicknesses','collar-pants-types'].includes(query.kind))entityId('product',item.id);
      if(item.parentId!==null){if(query.kind!=='categories'||typeof item.parentId!=='string')return detailFailure();entityId('category',item.parentId);}
    }
    return value as ProductMaintenanceCandidatePage;
  }catch{return detailFailure();}
}
export function createProductMaintenanceHttpReaderV2(options:HttpQueryOptions):ProductMaintenanceReader {
 const http=createHttpJsonQuery(options);
 return Object.freeze({contractVersion:2,readDetail:read=>http.post('/products/maintenance/v2/detail/query',{productId:read.parameters.productId},read.signal,value=>validateProductMaintenanceDetailV2(value,read.parameters.productId)),
 readCandidates:read=>{const q=parseProductMaintenanceCandidates({...read.parameters});return http.post('/products/maintenance/candidates/query',q,read.signal,value=>validateProductMaintenanceCandidates(value,q));}} satisfies ProductMaintenanceReader);
}

function mediaFailure(): never { throw new HttpQueryError('malformed-response', 'INVALID_PRODUCT_MEDIA_RESPONSE'); }
function mediaVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2147483647;
}
/** The opaque revision is never derived from a row version or treated as a grant. */
function controlledMediaUrl(value: unknown, options: Pick<HttpQueryOptions, 'origin' | 'basePath'>, productId: string, imageId: string, variant: 'thumbnail' | 'original'): string {
  if (typeof value !== 'string') return mediaFailure();
  const url = new URL(value), prefix = `${options.basePath.replace(/\/$/, '')}/products/media/${productId}/${imageId}/`;
  if (url.protocol !== 'https:' || url.origin !== options.origin || url.username || url.password || url.search || url.hash
    || url.href !== value || !url.pathname.startsWith(prefix)) return mediaFailure();
  const parts = url.pathname.slice(prefix.length).split('/');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0] ?? '') || parts[1] !== variant) return mediaFailure();
  return value;
}
export function validateProductEditorImages(value: unknown, productId: string, options: Pick<HttpQueryOptions, 'origin' | 'basePath'>): ProductEditorImages {
  try {
    entityId('product', productId);
    const root = record(value, ['productId', 'version', 'images']);
    if (root.productId !== productId || !mediaVersion(root.version) || !Array.isArray(root.images)) return mediaFailure();
    const ids = new Set<string>(), colors = new Set<string>();
    let previous: { order: number; id: string } | null = null;
    for (const value of root.images) {
      const row = record(value, ['id','version','role','colorId','displayOrder','mime','byteSize','createdAt','createdByAccountId','thumbnailUrl','thumbnailState']);
      if (typeof row.id !== 'string' || !mediaVersion(row.version) || ids.has(row.id.toLowerCase())) return mediaFailure();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.id)) return mediaFailure(); ids.add(row.id);
      if (row.role !== null && !['MAIN','WHITE_BACKGROUND','HANG_TAG','DETAIL','COLOR'].includes(row.role as string)) return mediaFailure();
      if (row.role === 'COLOR') {
        if (typeof row.colorId !== 'string' || colors.has(row.colorId.toLowerCase())) return mediaFailure();
        entityId('color', row.colorId); colors.add(row.colorId.toLowerCase());
      } else if (row.colorId !== null) return mediaFailure();
      if (typeof row.displayOrder !== 'number' || !Number.isInteger(row.displayOrder) || row.displayOrder < -2147483648 || row.displayOrder > 2147483647) return mediaFailure();
      if (previous && (row.displayOrder < previous.order || row.displayOrder === previous.order && row.id.toLowerCase() <= previous.id)) return mediaFailure();
      previous = { order: row.displayOrder, id: row.id.toLowerCase() };
      if (!['image/png','image/jpeg','image/webp'].includes(row.mime as string) || typeof row.byteSize !== 'string'
        || !/^[1-9]\d{0,6}$/.test(row.byteSize) || BigInt(row.byteSize) > 8388608n) return mediaFailure();
      if (typeof row.createdAt !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.createdAt) || !Number.isFinite(Date.parse(row.createdAt))) return mediaFailure();
      if (row.createdByAccountId !== null) { if (typeof row.createdByAccountId !== 'string') return mediaFailure(); entityId('account', row.createdByAccountId); }
      if (row.thumbnailState === 'READY') controlledMediaUrl(row.thumbnailUrl, options, productId, row.id, 'thumbnail');
      else if (row.thumbnailState !== 'UNAVAILABLE' || row.thumbnailUrl !== null) return mediaFailure();
    }
    return value as ProductEditorImages;
  } catch { return mediaFailure(); }
}
/** Constructing this read capability performs no IO and cannot upload or save images. */
export function createProductEditorMediaHttpReader(options: HttpQueryOptions): ProductEditorMediaReader {
  const http = createHttpJsonQuery(options), mediaOptions = Object.freeze({ origin: options.origin, basePath: options.basePath });
  return Object.freeze({
    readImages: read => {
      entityId('product', read.parameters.productId);
      return http.post('/products/maintenance/images/query', { productId: read.parameters.productId }, read.signal,
        value => validateProductEditorImages(value, read.parameters.productId, mediaOptions));
    },
    readOriginal: read => {
      const { productId, imageId } = read.parameters;
      entityId('product', productId); if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(imageId)) throw new HttpQueryError('invalid-request', 'INVALID_PRODUCT_IMAGE_ID');
      return http.post('/products/image/query', { productId, imageId }, read.signal, value => {
        try {
          const row = record(value, ['productId','imageId','url']);
          if (row.productId !== productId || row.imageId !== imageId) return mediaFailure();
          return { productId, imageId, url: controlledMediaUrl(row.url, mediaOptions, productId, imageId, 'original') };
        } catch { return mediaFailure(); }
      });
    },
  } satisfies ProductEditorMediaReader);
}
