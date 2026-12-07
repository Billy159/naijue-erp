import { parseTransferDetailQuery, parseTransferListQuery, parseTransferWarehouseQuery, parseTransferHistoryQuery, type TransferDetail, type TransferDetailQuery, type TransferListPage, type TransferListQuery, type TransferSummary, type TransferWarehouseQuery, type TransferWarehouseReference, type TransferWarehousePage as NativeWarehousePage, type TransferHistoryEntry, type TransferHistoryQuery } from '../../../../packages/application/src/transfer-query-service.ts';
import type { QueryRead } from '../loading/index.ts';
import type { ProductReadOnlyReader } from '../inventory/index.ts';
import { entityId, type DocumentStatus } from '../../../../packages/domain/src/index.ts';
import { createHttpJsonQuery, createDocumentHistoryHttpReader, type HttpQueryOptions } from '../transport/index.ts';

export type TransferWire<T> = T extends bigint ? string : T extends string | number | boolean | null | undefined ? T : T extends readonly (infer U)[] ? readonly TransferWire<U>[] : T extends object ? { readonly [K in keyof T]: TransferWire<T[K]> } : T;
export type TransferListDto = TransferWire<TransferListPage>;
export type TransferSummaryDto = TransferWire<TransferSummary>;
export type TransferDetailDto = TransferWire<TransferDetail>;
export interface TransferReader { readonly readHistory?: TransferHistoryReader['readHistory']; readList(read: QueryRead<TransferListQuery>): Promise<TransferListDto>; readDetail(read: QueryRead<TransferDetailQuery>): Promise<TransferDetailDto> }
export interface TransferProductCapability { readonly reader: ProductReadOnlyReader; readonly loadStyles: () => Promise<void> }
export type TransferWarehouseParameters = TransferWarehouseQuery;
export type TransferWarehouse = TransferWarehouseReference;
export type TransferWarehousePage = TransferWire<NativeWarehousePage>;
export interface TransferWarehouseReader { readWarehouses(read: QueryRead<TransferWarehouseParameters>): Promise<TransferWarehousePage> }
export interface TransferFilterDraft { readonly startDate: string; readonly endDate: string; readonly statuses: readonly ('DRAFT' | 'APPROVED' | 'VOID')[]; readonly from: readonly TransferWarehouse[]; readonly to: readonly TransferWarehouse[]; readonly number: string }
export const emptyTransferFilter = (): TransferFilterDraft => ({ startDate: '', endDate: '', statuses: [], from: [], to: [], number: '' });
export type { TransferListQuery, TransferDetailQuery };
const obj = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('Invalid native transfer response.'); return v as Record<string, unknown>; };
export function transferListResponse(value: unknown, p: Readonly<TransferListQuery>): TransferListDto { const r = obj(value); if (r.page !== p.page || r.pageSize !== p.pageSize || !Array.isArray(r.items) || typeof r.exactTotal !== 'string') throw new TypeError('Invalid native transfer response.'); return value as TransferListDto; }
export function transferDetailResponse(value: unknown, p: Readonly<TransferDetailQuery>, _currentListCategories?: true): TransferDetailDto { const r = obj(value), doc = obj(r.document), h = obj(doc.header), refs = obj(r.references); if (h.id !== p.transferId || !Array.isArray(doc.lines)) throw new TypeError('Invalid native transfer response.'); entityId('transfer', h.id as string); for (const key of ['fromHallId', 'toHallId'] as const) if (Object.hasOwn(refs, key)) entityId('hall', refs[key] as string); return value as TransferDetailDto; }
export function transferWarehousesResponse(value: unknown, p: Readonly<TransferWarehouseParameters>): TransferWarehousePage { const r = obj(value); if (r.page !== p.page || r.pageSize !== p.pageSize || !Array.isArray(r.items) || typeof r.exactTotal !== 'string') throw new TypeError('Invalid native transfer response.'); return value as TransferWarehousePage; }
export function createTransferHttpReader(options: HttpQueryOptions, viewCurrentCategories?: true): TransferReader {
  const http = createHttpJsonQuery(options);
  const detailHttp = createHttpJsonQuery({ ...options, fetch: (i, init) => { const h = new Headers(init.headers); h.set('x-naijue-document-summary', 'category-v2'); if (viewCurrentCategories) h.set('x-naijue-document-list', 'ordinary-v1'); return options.fetch(i, { ...init, headers: h }); } });
  return Object.freeze({
    readHistory: createTransferHistoryHttpReader(options).readHistory,
    readList(read) { const f = read.parameters.filter, body = { filter: { startDate: f.startDate, endDate: f.endDate, statuses: [...f.statuses], fromWarehouseIds: [...f.fromWarehouseIds], toWarehouseIds: [...f.toWarehouseIds], number: f.number }, page: read.parameters.page, pageSize: read.parameters.pageSize }, p = parseTransferListQuery(body); return http.post('/transfers/query', body, read.signal, v => transferListResponse(v, p)); },
    readDetail(read) { const body = { transferId: read.parameters.transferId }, p = parseTransferDetailQuery(body); return detailHttp.post('/transfers/detail/query', body, read.signal, v => transferDetailResponse(v, p, viewCurrentCategories)); },
  } satisfies TransferReader);
}
export function createTransferWarehouseHttpReader(options: HttpQueryOptions): TransferWarehouseReader {
  const http = createHttpJsonQuery(options);
  return Object.freeze({ readWarehouses(read) { const p = parseTransferWarehouseQuery({ search: read.parameters.search, selectedIds: [...read.parameters.selectedIds], page: read.parameters.page, pageSize: read.parameters.pageSize }); return http.post('/transfers/warehouses/query', { search: p.search, selectedIds: [...p.selectedIds], page: p.page, pageSize: p.pageSize }, read.signal, v => transferWarehousesResponse(v, p)); } } satisfies TransferWarehouseReader);
}
export interface TransferHistoryPageDto { readonly transferId: string; readonly page: number; readonly pageSize: number; readonly exactTotal: string; readonly items: readonly TransferHistoryEntry[] }
export interface TransferHistoryReader { readHistory(read: QueryRead<TransferHistoryQuery>): Promise<TransferHistoryPageDto> }
export const createTransferHistoryHttpReader = (options: HttpQueryOptions): TransferHistoryReader => createDocumentHistoryHttpReader<'transferId', number, TransferHistoryQuery>(options, { endpoint: '/transfers/history/query', idKey: 'transferId', label: 'transfer', parseQuery: parseTransferHistoryQuery });
export const transferStatusLabels: Readonly<Record<DocumentStatus, string>> = { DRAFT: '未审核', APPROVED: '已审核', VOID: '已作废' };
export function transferParameters(draft: TransferFilterDraft, pageSize: TransferPageSize): TransferListQuery {
  if (!transferPageSizes.includes(pageSize)) throw new TypeError('Unsupported transfer page size.');
  return parseTransferListQuery({ filter: { startDate: draft.startDate || null, endDate: draft.endDate || null, statuses: [...draft.statuses], fromWarehouseIds: draft.from.map(i => i.id), toWarehouseIds: draft.to.map(i => i.id), number: draft.number.trim() || null }, page: 1, pageSize });
}
export type TransferLineDto = TransferDetailDto['document']['lines'][number];
export type TransferCatalogSkuDto = TransferDetailDto['catalog']['skus'][number];
export interface TransferMatrixRow { readonly key: string; readonly current: TransferCatalogSkuDto; readonly skus: ReadonlyMap<string, TransferCatalogSkuDto>; readonly lines: readonly TransferLineDto[]; readonly quantities: ReadonlyMap<string, bigint>; readonly total: bigint }
export interface TransferMatrixSection { readonly group: TransferDetailDto['catalog']['sizeGroups'][number]; readonly rows: readonly TransferMatrixRow[] }
const rowKey = (sku: TransferCatalogSkuDto) => JSON.stringify([sku.productId, sku.colorId, sku.fitId]);
export function transferMatrix(data: TransferDetailDto): readonly TransferMatrixSection[] {
  const skuById = new Map(data.catalog.skus.map(s => [s.skuId, s])), actualRows = new Map<string, { current: TransferCatalogSkuDto; lines: TransferLineDto[] }>(), tupleSkus = new Map<string, Map<string, TransferCatalogSkuDto>>();
  for (const line of data.document.lines) {
    const sku = skuById.get(line.skuId); if (!sku) throw new TypeError('Transfer line has no canonical SKU.');
    const key = rowKey(sku), row = actualRows.get(key) ?? (actualRows.set(key, { current: sku, lines: [] }), actualRows.get(key)!);
    row.lines.push(line);
  }
  for (const sku of data.catalog.skus) {
    const key = rowKey(sku), row = tupleSkus.get(key) ?? (tupleSkus.set(key, new Map()), tupleSkus.get(key)!);
    if (row.has(sku.sizeId)) throw new TypeError('Duplicate canonical transfer SKU combination.');
    row.set(sku.sizeId, sku);
  }
  const sections = new Map<string, TransferMatrixRow[]>();
  for (const [key, src] of actualRows) {
    const quantities = new Map<string, bigint>(); let total = 0n;
    for (const l of src.lines) { const v = BigInt(l.quantity); quantities.set(l.skuId, (quantities.get(l.skuId) ?? 0n) + v); total += v; }
    const rows = sections.get(src.current.sizeGroupId) ?? (sections.set(src.current.sizeGroupId, []), sections.get(src.current.sizeGroupId)!);
    rows.push({ key, current: src.current, skus: tupleSkus.get(key)!, lines: src.lines, quantities, total });
  }
  const output = data.catalog.sizeGroups.flatMap(group => { const rows = sections.get(group.sizeGroupId); return rows ? [{ group, rows }] : []; });
  if (output.length !== sections.size) throw new TypeError('Missing canonical transfer size group.');
  return output;
}
export function transferCount(value: string): string { if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new TypeError('Invalid exact transfer count.'); return value.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function transferUpdatedMinute(value: string): string {
  const date = new Date(value); if (Number.isNaN(date.getTime())) throw new TypeError('Invalid transfer timestamp.');
  const p = Object.fromEntries(clock.formatToParts(date).map(({ type, value: part }) => [type, part]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
export const transferPageSizes = [20, 50, 100, 200] as const;
export type TransferPageSize = (typeof transferPageSizes)[number];
export function transferPageFacts(page: number, pageSize: number, exactTotal: string | null) {
  if (!Number.isSafeInteger(page) || page < 1 || !transferPageSizes.includes(pageSize as TransferPageSize) || !Number.isSafeInteger(page * pageSize)) throw new TypeError('Invalid transfer page.');
  const total = BigInt(exactTotal ?? '0'), size = BigInt(pageSize), offset = BigInt(page - 1) * size;
  if (total < 0n) throw new TypeError('Invalid transfer total.');
  const pages = total === 0n ? 1n : (total + size - 1n) / size;
  return { pages, first: total > offset ? offset + 1n : 0n, last: total > offset ? total < offset + size ? total : offset + size : 0n, canNext: BigInt(page) < pages && Number.isSafeInteger((page + 1) * pageSize) };
}
