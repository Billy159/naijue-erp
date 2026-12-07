import { parseSalesDetailQuery, parseSalesListQuery, parseSalesFilterReferenceQuery, parseSalesHistoryQuery, type SalesDetail, type SalesDetailQuery, type SalesListQuery, type SalesQueryPageSize, type SalesSummary, type SalesFilterReferenceKind, type SalesFilterReference, type SalesFilterReferenceQuery, type SalesFilterReferencePage, type SalesHistoryEntry, type SalesHistoryQuery } from '../../../../packages/application/src/sales-query-service.ts';
import { entityId, type DocumentStatus, type SalesDocument, type SalesHeaderRow, type SalesLineRow, type SalesSettlementRow } from '../../../../packages/domain/src/index.ts';
import type { QueryRead } from '../loading/index.ts';
import { createHttpJsonQuery, createDocumentHistoryHttpReader, type HttpQueryOptions } from '../transport/index.ts';
import type { HistoricalSalesHallEvidence } from '../../../../packages/application/src/sales-domain-rules.ts';

type ExactWire<T> = { readonly [K in keyof T]: T[K] extends bigint ? string : T[K] extends bigint | null ? string | null : T[K] };
export type SalesSummaryDto = ExactWire<SalesSummary>;
export type SalesHeaderDto = ExactWire<SalesHeaderRow>;
export type SalesLineDto = ExactWire<SalesLineRow>;
export type SalesSettlementDto = Omit<ExactWire<SalesSettlementRow>, 'paymentMethodId'> & { readonly paymentMethodId: string | null };
export interface SalesListDto { readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: string; readonly items: readonly SalesSummaryDto[] }
type SummaryWire<T> = T extends bigint ? string : T extends readonly (infer U)[] ? readonly SummaryWire<U>[] : T extends object ? { readonly [K in keyof T]: SummaryWire<T[K]> } : T;
export interface SalesDetailDto extends Pick<SalesDetail, 'stockBasis' | 'referenceNames' | 'settlementNames' | 'historicalHallEvidence' | 'historicalHallDiffersFromCurrent'> {
  readonly historicalSaleOrigin?: { readonly kind: 'SIGNED_SALE'; readonly originalOrderDiscount: string };
  readonly productSummary?: SummaryWire<NonNullable<SalesDetail['productSummary']>>;
  readonly categorySummary?: SummaryWire<NonNullable<SalesDetail['categorySummary']>>;
  readonly document: Omit<SalesDocument, 'header' | 'lines' | 'settlements'> & { readonly header: SalesHeaderDto; readonly lines: readonly SalesLineDto[]; readonly settlements: readonly SalesSettlementDto[] };
}
export interface SalesReader { readonly readHistory?: SalesHistoryReader['readHistory']; readList(read: QueryRead<SalesListQuery>): Promise<SalesListDto>; readDetail(read: QueryRead<SalesDetailQuery>): Promise<SalesDetailDto> }
export type SalesReferenceKind = SalesFilterReferenceKind;
export type SalesReference = SalesFilterReference;
export type SalesReferenceParameters = SalesFilterReferenceQuery;
export interface SalesReferencePage extends Omit<SalesFilterReferencePage, 'exactTotal'> { readonly exactTotal: string }
export interface SalesReferenceReader { readReferences(read: QueryRead<SalesReferenceParameters>): Promise<SalesReferencePage> }
export type SalesBusinessTypeGroup = 'SALE' | 'RETURN_EXCHANGE';
export interface SalesFilterDraft { readonly startDate: string; readonly endDate: string; readonly statuses: readonly DocumentStatus[]; readonly businessTypes: readonly SalesBusinessTypeGroup[]; readonly hall: readonly SalesReference[]; readonly salesperson: readonly SalesReference[]; readonly customer: readonly SalesReference[]; readonly warehouse: readonly SalesReference[]; readonly number: string }
export const emptySalesFilter = (): SalesFilterDraft => ({ startDate: '', endDate: '', statuses: [], businessTypes: [], hall: [], salesperson: [], customer: [], warehouse: [], number: '' });
export type { SalesDetailQuery, SalesListQuery, SalesQueryPageSize };
const obj = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('Invalid sales read response.'); return v as Record<string, unknown>; };
export function salesListResponse(value: unknown, p: Readonly<SalesListQuery>): SalesListDto { const r = obj(value); if (r.page !== p.page || r.pageSize !== p.pageSize || !Array.isArray(r.items) || typeof r.exactTotal !== 'string') throw new TypeError('Invalid sales read response.'); return value as SalesListDto; }
export function salesDetailResponse(value: unknown, p: Readonly<SalesDetailQuery>): SalesDetailDto { const r = obj(value), doc = obj(r.document), h = obj(doc.header); if (h.id !== p.salesId || !Array.isArray(doc.lines) || !Array.isArray(doc.settlements)) throw new TypeError('Invalid sales read response.'); entityId('sales', h.id as string); return value as SalesDetailDto; }
export function salesReferencesResponse(value: unknown, p: Readonly<SalesReferenceParameters>): SalesReferencePage { const r = obj(value); if (r.page !== p.page || !Array.isArray(r.items) || typeof r.exactTotal !== 'string') throw new TypeError('Invalid sales read response.'); return value as SalesReferencePage; }
export function createSalesHttpReader(options: HttpQueryOptions, detailMode?: "view-v1" | "edit-v1"): SalesReader {
  const http = createHttpJsonQuery(options);
  const detailHttp = createHttpJsonQuery({ ...options, fetch: (i, init) => { const h = new Headers(init.headers); h.set('x-naijue-document-summary', 'category-v2'); if (detailMode) h.set('x-naijue-sales-detail', detailMode); return options.fetch(i, { ...init, headers: h }); } });
  return Object.freeze({
    readHistory: createSalesHistoryHttpReader(options).readHistory,
    readList(read) { const f = read.parameters.filter, parsed = parseSalesListQuery({ filter: { startDate: f.startDate, endDate: f.endDate, statuses: f.statuses, businessTypes: f.businessTypes, hallIds: f.hallIds, salespersonIds: f.salespersonIds, customerIds: f.customerIds, warehouseIds: f.warehouseIds, number: f.number }, page: read.parameters.page, pageSize: read.parameters.pageSize }); return http.post('/sales/query', parsed, read.signal, v => salesListResponse(v, parsed)); },
    readDetail(read) { const parsed = parseSalesDetailQuery({ salesId: read.parameters.salesId }); return detailHttp.post('/sales/detail/query', { salesId: parsed.salesId }, read.signal, v => salesDetailResponse(v, parsed)); },
  } satisfies SalesReader);
}
export function createSalesFilterReferenceHttpReader(options: HttpQueryOptions): SalesReferenceReader {
  const http = createHttpJsonQuery(options);
  return Object.freeze({ readReferences(read) { const { kind, search, page, pageSize } = read.parameters, body = { kind, search, page, pageSize }, parsed = parseSalesFilterReferenceQuery(body); return http.post('/sales/references/query', body, read.signal, v => salesReferencesResponse(v, parsed)); } } satisfies SalesReferenceReader);
}
export interface SalesHistoryPageDto { readonly salesId: string; readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: string; readonly items: readonly SalesHistoryEntry[] }
export interface SalesHistoryReader { readHistory(read: QueryRead<SalesHistoryQuery>): Promise<SalesHistoryPageDto> }
export const createSalesHistoryHttpReader = (options: HttpQueryOptions): SalesHistoryReader => createDocumentHistoryHttpReader<'salesId', SalesQueryPageSize, SalesHistoryQuery>(options, { endpoint: '/sales/history/query', idKey: 'salesId', label: 'sales', parseQuery: parseSalesHistoryQuery });
export const salesStatusLabels: Readonly<Record<DocumentStatus, string>> = { DRAFT: '未审核', APPROVED: '已审核', VOID: '已作废' };
const salesTypeGroupLabels = { SALE: '销售', RETURN_EXCHANGE: '退货/换货' } as const;
export function salesParameters(draft: SalesFilterDraft, pageSize: SalesQueryPageSize): SalesListQuery {
  if (!Array.isArray(draft.businessTypes) || draft.businessTypes.length > 2 || new Set(draft.businessTypes).size !== draft.businessTypes.length || !Array.from(draft.businessTypes).every(v => typeof v === 'string' && Object.hasOwn(salesTypeGroupLabels, v))) throw new TypeError('Invalid sales business type group.');
  return parseSalesListQuery({ filter: { startDate: draft.startDate || null, endDate: draft.endDate || null, statuses: draft.statuses, businessTypes: draft.businessTypes.flatMap(v => v === 'RETURN_EXCHANGE' ? ['RETURN', 'EXCHANGE'] : ['SALE']), hallIds: draft.hall.map(i => i.id), salespersonIds: draft.salesperson.map(i => i.id), customerIds: draft.customer.map(i => i.id), warehouseIds: draft.warehouse.map(i => i.id), number: draft.number.trim() || null }, page: 1, pageSize });
}
export function salesMoney(value: string): string {
  if (!/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(value)) throw new TypeError('Invalid exact sales amount.');
  const neg = value.startsWith('-'), padded = (neg ? value.slice(1) : value).padStart(3, '0');
  return `${neg ? '-' : ''}${padded.slice(0, -2)}.${padded.slice(-2)}`;
}
export function salesCount(value: string): string { if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new TypeError('Invalid exact count.'); return value.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
export function pageFacts(page: number, pageSize: SalesQueryPageSize, exactTotal: string | null) {
  const total = BigInt(exactTotal ?? '0'), size = BigInt(pageSize), offset = BigInt(page - 1) * size, pages = total === 0n ? 1n : (total + size - 1n) / size;
  return { pages, first: total > offset ? offset + 1n : 0n, last: total > offset ? (total < offset + size ? total : offset + size) : 0n, canNext: BigInt(page) < pages && Number.isSafeInteger((page + 1) * pageSize) };
}
export function salesHallLabel(name: string | null | undefined, hallId: string | null, evidence?: HistoricalSalesHallEvidence, historical = false, differsFromCurrent = false): string {
  const label = hallId === null ? '未记录' : name || hallId;
  if (!evidence) return hallId === null ? '未记录（待核）' : historical ? `${label}（取值依据未记录）` : label;
  if (differsFromCurrent) return `${label}（已调整，与导入取值不同）`;
  if (evidence.format_version === 'HISTORICAL_SALES_HALL_EVIDENCE_V2' && evidence.source_capture === null) return `${label}（经批准的迁移裁决）`;
  if (evidence.basis === 'PENDING_REVIEW') return '营业厅待核（仓库归属未明确）';
  if (evidence.format_version === 'HISTORICAL_SALES_HALL_EVIDENCE_V2' && evidence.has_difference && !evidence.review_required) return `${label}（按已确认仓库归属推定）`;
  if (evidence.has_difference) return `${label}（保留原厅，归属差异待核）`;
  if (evidence.review_required) return `${label}（保留原厅，仓库归属待核）`;
  return evidence.basis === 'MIGRATION_DERIVED' ? `${label}（按仓所属厅推定）` : `${label}（原单记录）`;
}
export function historicalHallFacts(evidence: HistoricalSalesHallEvidence): readonly (readonly [string, string | null])[] {
  if (evidence.format_version === 'HISTORICAL_SALES_HALL_EVIDENCE_V2') {
    const c = evidence.source_capture;
    return [['营业厅取值依据', c === null ? '经批准的迁移裁决，并非原始记录或来源采集' : '迁移派生：沿已确认仓库关系推定，并非原始记录'], ['原单营业厅编号', evidence.original_hall_id], ['采用营业厅编号', evidence.selected_hall_id], ['取值仓库编号', evidence.warehouse_id], ['目标仓库所属厅编号', evidence.target_snapshot.hall_id], ['目标仓库版本', String(evidence.target_snapshot.version)], ['目标仓库采集时间', evidence.target_snapshot.captured_at], ['来源仓库编号', c?.runtime_warehouse_id ?? null], ['来源原生版本', c?.source_native_version == null ? null : String(c.source_native_version)], ['来源有效版本', c === null ? null : String(c.effective_version)], ['来源仓库所属厅编号', c?.runtime_hall_ids.join('、') ?? null], ['来源归属采集时间', c?.captured_at ?? null], ['营业厅差异', evidence.has_difference ? evidence.review_required ? '来源存在多厅，待核' : '来源存在多厅，按已确认单厅关系采用' : '无已知差异'], ['营业厅复核状态', c === null ? '经批准的迁移裁决' : evidence.review_required ? '待核' : evidence.resolution === null ? '无需差异复核' : '已有明确归属裁决']];
  }
  return [['营业厅取值依据', evidence.basis === 'MIGRATION_DERIVED' ? '迁移派生：按仓库采集时所属厅推定，并非原始记录' : evidence.basis === 'ORIGINAL' ? '保留原单营业厅' : '待核：原厅及仓库所属厅均未明确'], ['原单营业厅编号', evidence.original_hall_id], ['采用营业厅编号', evidence.selected_hall_id], ['取值仓库编号', evidence.warehouse_id], ['仓库采集时所属厅编号', evidence.warehouse_hall_id_at_capture], ['仓库采集版本', evidence.warehouse_version === null ? null : String(evidence.warehouse_version)], ['仓库归属采集时间', evidence.captured_at], ['营业厅差异', evidence.has_difference ? '原厅与仓库所属厅不同，保留原值，待核' : '无已知差异'], ['营业厅复核状态', evidence.review_required ? '待核' : '无需差异复核']];
}
export const isCurrentPureReturn = (data: SalesDetailDto): boolean => data.stockBasis === 'RUNTIME_LEDGER' && data.document.header.businessType === 'RETURN' && data.document.lines.length > 0 && data.document.lines.every(r => /^-[1-9]\d*$/.test(r.quantity));
export const isCurrentPureReturnListRow = (row: { readonly currentPureReturn?: true | undefined; readonly dataset: string; readonly businessType: string }): boolean => row.currentPureReturn === true && row.dataset === 'LIVE' && row.businessType === 'RETURN';
