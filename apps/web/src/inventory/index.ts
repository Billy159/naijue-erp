import { LatestQuery, type QueryRead } from '../loading/index.ts';
import { HttpQueryError, createHttpJsonQuery, type HttpQueryOptions } from '../transport/index.ts';
import { checkedInventoryLedgerBalanceTransition, parseInventoryLedgerQuery, type InventoryLedgerBusinessType, type InventoryLedgerEntry, type InventoryLedgerPage, type InventoryLedgerQuery, type InventoryLedgerBalanceTransition } from '../../../../packages/application/src/inventory-services.ts';
import type { ReadScope } from '../loading/index.ts';
import { entityId } from '../../../../packages/domain/src/index.ts';
import type { ProductFullPageReadOnlyReader } from '../products/index.ts';
import { canViewProductSupplier } from '../products/index.ts';
import { inventoryProductResponse } from '../transport/index.ts';
import { INVENTORY_OUTPUT_FRAME_MAX_BYTES, parseInventoryOutputQuery } from '../../../../packages/application/src/inventory-services.ts';
export type { InventoryLedgerBusinessType, InventoryLedgerCursor, InventoryLedgerEntry, InventoryLedgerFilter, InventoryLedgerPage, InventoryLedgerQuery } from '../../../../packages/application/src/inventory-services.ts';

export type InventoryPageSize = 100 | 200 | 500;
export type CandidateKind = 'product' | 'category' | 'warehouse' | 'supplier' | 'fit' | 'season';
export interface Selection { readonly id: string; readonly label: string }
export interface InventoryFilter { readonly products: readonly Selection[]; readonly categories: readonly Selection[]; readonly warehouses: readonly Selection[]; readonly suppliers: readonly Selection[]; readonly fits: readonly Selection[]; readonly seasons: readonly Selection[] }
export interface InventoryParameters { readonly filter: InventoryFilter; readonly page: number; readonly pageSize: InventoryPageSize }
export interface CandidateParameters { readonly kind: CandidateKind; readonly search: string; readonly page: number; readonly pageSize: 20; readonly selectedIds: readonly string[]; readonly categoryIds: readonly string[] }
export interface Candidate extends Selection { readonly code?: string; readonly name?: string; readonly parentId?: string | null; readonly disabled?: boolean; readonly parentLabel?: string; readonly depth?: 0 | 1 }
export interface CandidatePage { readonly items: readonly Candidate[]; readonly exactTotal: number; readonly page: number }
export type StockCell = { readonly state: 'known'; readonly skuId: string | null; readonly quantity: string } | { readonly state: 'unknown'; readonly skuId: string };
export interface StockTotal { readonly knownQuantity: string; readonly completeness: 'complete' | 'incomplete'; readonly unknownCells: number }
export interface InventorySize extends Selection {}
export interface InventoryRow { readonly warehouse: Selection; readonly cells: Readonly<Record<string, StockCell>>; readonly total: StockTotal }
export interface InventoryColorFit { readonly color: Selection; readonly fit: Selection; readonly rows: readonly InventoryRow[]; readonly sizeTotals: Readonly<Record<string, StockTotal>>; readonly total: StockTotal; readonly skus?: readonly { readonly sizeId: string; readonly skuId: string; readonly mainBarcode?: string | null }[] }
export interface InventoryProduct { readonly id: string; readonly code: string; readonly name: string; readonly categoryLabel: string; readonly supplierLabel: string; readonly seasonLabel: string; readonly systemCode?: string | null; readonly retailPrice?: string | null; readonly sizeGroup: Selection; readonly sizes: readonly InventorySize[]; readonly colorFits: readonly InventoryColorFit[]; readonly sizeTotals: Readonly<Record<string, StockTotal>>; readonly total: StockTotal }
export interface InventoryPage { readonly page: number; readonly pageSize: InventoryPageSize; readonly exactTotalProducts: number; readonly products: readonly InventoryProduct[]; readonly warehouseLabels: readonly string[]; readonly allMatchesTotal: StockTotal; readonly readReference: string }
export type InventoryPageRows = Omit<InventoryPage, 'allMatchesTotal'>;
export type InventoryPageView = InventoryPageRows & { readonly allMatchesTotal?: StockTotal };
export interface InventoryReader { readPage?(read: QueryRead<InventoryParameters>): Promise<InventoryPageView>; readTotal?(read: QueryRead<InventoryParameters>): Promise<StockTotal>; readInventory(read: QueryRead<InventoryParameters>): Promise<InventoryPage>; readCandidates(read: QueryRead<CandidateParameters>): Promise<CandidatePage> }
export interface InventoryOutputData { readonly readReference: string; readonly exactTotalProducts: number; readonly warehouseLabels: readonly string[]; readonly allMatchesTotal: StockTotal; readonly products: readonly InventoryProduct[] }
export type InventoryOutputChunk = ({ readonly kind: 'summary' } & Omit<InventoryOutputData, 'products'>) | { readonly kind: 'product'; readonly product: InventoryProduct } | ({ readonly kind: 'complete' } & Omit<InventoryOutputData, 'products'>);
export interface InventoryOutputReader { streamOutput?(read: QueryRead<InventoryFilter>): AsyncIterable<InventoryOutputChunk>; readOutput(read: QueryRead<InventoryFilter>): Promise<InventoryOutputData> }
export interface InventoryOutputCapability { readonly reader: InventoryOutputReader; readonly onAccessFailure: (error: HttpQueryError) => void }
export interface InventoryCellTarget { readonly productId: string; readonly productLabel: string; readonly color: Selection; readonly fit: Selection; readonly size: Selection; readonly warehouse: Selection; readonly skuId: string; readonly readReference: string }
export interface InventoryActions { readonly onOpenCell?: (target: InventoryCellTarget) => void; readonly onViewProduct?: (product: Selection) => void }
export interface InventoryDisplaySettings { readonly category: boolean; readonly supplier: boolean; readonly fit: boolean; readonly sizeGroup: boolean; readonly season: boolean; readonly subtotal: boolean; readonly total: boolean; readonly sizeDescription: boolean }
export const defaultDisplaySettings: InventoryDisplaySettings = { category: true, supplier: false, fit: false, sizeGroup: false, season: false, subtotal: false, total: true, sizeDescription: false };
export const emptyInventoryFilter = (): InventoryFilter => ({ products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] });
export interface ProductParameters { readonly productId: string }
export interface ProductBasics { readonly productId: string; readonly code: string; readonly name: string; readonly categoryLabel: string | null; readonly yearLabel: string | null; readonly seasonLabel: string | null; readonly supplierLabel: string | null; readonly systemCode: string | null; readonly thickness?: string | null; readonly collarPantsType?: string | null; readonly retailPrice: string | null }
export interface ProductSku { readonly id: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string }
export interface ProductSpecifications { readonly productId: string; readonly sizeGroup: Selection | null; readonly colors: readonly Selection[]; readonly fits: readonly Selection[]; readonly sizes: readonly Selection[]; readonly skus: readonly ProductSku[] }
export interface ProductImageSummary { readonly id: string; readonly label: string; readonly thumbnailUrl: string; readonly role?: 'MAIN' | 'WHITE_BACKGROUND' | 'HANG_TAG' | 'DETAIL' | 'COLOR' | null; readonly colorId?: string | null }
export interface ProductImages { readonly productId: string; readonly images: readonly ProductImageSummary[] }
export interface ProductImageParameters extends ProductParameters { readonly imageId: string }
export interface ProductImage { readonly productId: string; readonly imageId: string; readonly url: string }
export interface ProductReadOnlyReader { readProductBasics(read: QueryRead<ProductParameters>): Promise<ProductBasics | null>; readProductSpecifications(read: QueryRead<ProductParameters>): Promise<ProductSpecifications | null>; readProductImages(read: QueryRead<ProductParameters>): Promise<ProductImages | null>; readProductImage(read: QueryRead<ProductImageParameters>): Promise<ProductImage> }
export interface InventoryLedgerReader { readLedger(read: QueryRead<InventoryLedgerQuery>): Promise<InventoryLedgerPage> }
export interface InventoryLedgerCapability { readonly reader: InventoryLedgerReader; readonly onAccessFailure: (error: HttpQueryError) => void; readonly onOpenSource?: (entry: InventoryLedgerEntry) => boolean | Promise<boolean> }
export function checkedLedgerPage(value: unknown, p: InventoryLedgerQuery): InventoryLedgerPage {
  const row = value as InventoryLedgerPage | null, bad = (): never => { throw new HttpQueryError('malformed-response', 'INVALID_INVENTORY_LEDGER_RESPONSE'); };
  if (!row || typeof row !== 'object' || row.pageSize !== p.pageSize || row.warehouse?.id !== p.warehouseId || row.sku?.id !== p.skuId || !Array.isArray(row.entries)) return bad();
  for (const e of row.entries) if (e.display) checkedInventoryLedgerBalanceTransition(e.display.balanceTransition, { eventKind: e.eventKind, sourceKind: e.source.kind, quantityDelta: e.quantityDelta }, bad);
  return row;
}
export function createInventoryLedgerHttpReader(options: HttpQueryOptions): InventoryLedgerReader {
  const http = createHttpJsonQuery(options);
  const recordedHttp = createHttpJsonQuery({ ...options, fetch: async (input, init) => { const headers = new Headers(init.headers); headers.set('X-Naijue-Ledger-Transition', 'recorded-v1'); const res = await options.fetch(input, { ...init, headers }); if (res.status === 200 && res.headers.get('X-Naijue-Ledger-Transition') !== 'recorded-v1') { try { void res.body?.cancel().catch(() => {}); } catch {} throw new HttpQueryError('unavailable', 'INVENTORY_LEDGER_CONTRACT_UPGRADE_REQUIRED'); } return res; } });
  return Object.freeze({ readLedger: read => { const { warehouseId, skuId, pageSize, after, page, filter } = read.parameters, numbered = page !== undefined || filter !== undefined, params = parseInventoryLedgerQuery({ warehouseId, skuId, pageSize, after: after ? { postedAt: after.postedAt, entryId: after.entryId } : null, ...(numbered ? { page, filter: filter ? { dateFrom: filter.dateFrom, dateTo: filter.dateTo, businessType: filter.businessType, source: filter.source } : filter } : {}) }); return (numbered ? recordedHttp : http).post('/inventory/ledger/query', params, read.signal, v => checkedLedgerPage(v, params)); } } satisfies InventoryLedgerReader);
}
export const createInventoryLedgerQuery = (scope: ReadScope, reader: InventoryLedgerReader, denied: (e: HttpQueryError) => void) => new LatestQuery<InventoryLedgerQuery, InventoryLedgerPage>({ scope, execute: async read => { try { return checkedLedgerPage(await reader.readLedger(read), read.parameters); } catch (e) { if (scope.active && !read.signal.aborted && e instanceof HttpQueryError && (e.kind === 'unauthenticated' || e.kind === 'forbidden')) { scope.dispose(); denied(e); } throw e; } } });
export const ledgerBusinessTypeLabels: Readonly<Record<InventoryLedgerBusinessType, string>> = { BASELINE: '库存初始化 / 期初', TRANSFER_IN: '调拨入', TRANSFER_OUT: '调拨出', SALE: '销货出库', RETURN: '退货入库', EXCHANGE: '换货', UNAPPROVE: '弃审', UNKNOWN: '未知类型' };
export function ledgerBusinessTypeLabel(entry: InventoryLedgerEntry): string {
  if (entry.eventKind === 'UNAPPROVE') return entry.source.kind === 'TRANSFER' ? (entry.source.endpoint === 'FROM' ? '调拨弃审（退回）' : '调拨弃审（扣回）') : entry.source.kind === 'SALES' ? '销货单弃审' : ledgerBusinessTypeLabels.UNAPPROVE;
  return ledgerBusinessTypeLabels[entry.display?.businessType ?? 'UNKNOWN'];
}
export function ledgerBalanceTransitionView(transition: InventoryLedgerBalanceTransition): { readonly text: string; readonly title: string } {
  if (transition.state === 'KNOWN') return Object.freeze({ text: `${formatQuantity(transition.before)} → ${formatQuantity(transition.after)}`, title: '本条流水已保存的变化前后库存' });
  if (transition.state === 'UNKNOWN') return Object.freeze({ text: '未知 → 未知', title: '未保存本条流水的变化前后库存' });
  throw new TypeError('Invalid inventory ledger balance transition view');
}
export interface InventoryDisplaySource { readonly productId: string; readonly color: Selection; readonly fit: Selection; readonly warehouse: Selection; readonly size: InventorySize; readonly cell: StockCell }
export type InventoryDisplayCell = { readonly state: 'known'; readonly quantity: string; readonly sources: readonly InventoryDisplaySource[] } | { readonly state: 'unknown'; readonly knownQuantity: string; readonly unknownCells: number; readonly sources: readonly InventoryDisplaySource[] };
export interface InventoryDisplayRow { readonly warehouse: Selection; readonly cells: Readonly<Record<string, InventoryDisplayCell>>; readonly total: StockTotal; readonly sources: readonly { readonly group: InventoryColorFit; readonly row: InventoryRow }[] }
export interface InventoryDisplayColor { readonly color: Selection; readonly fit: null; readonly rows: readonly InventoryDisplayRow[]; readonly sizeTotals: Readonly<Record<string, StockTotal>>; readonly total: StockTotal; readonly sources: readonly InventoryColorFit[] }
export type InventoryKnownDisplaySource = InventoryDisplaySource & { readonly cell: Extract<StockCell, { state: 'known' }> };
export type InventoryIdentifiedDisplaySource = InventoryDisplaySource & { readonly cell: StockCell & { readonly skuId: string } };
export const identifiedDisplaySources = (c: InventoryDisplayCell): readonly InventoryIdentifiedDisplaySource[] => c.sources.filter((s): s is InventoryIdentifiedDisplaySource => s.cell.skuId !== null);
export const knownDisplaySources = (c: InventoryDisplayCell): readonly InventoryKnownDisplaySource[] => c.sources.filter((s): s is InventoryKnownDisplaySource => s.cell.state === 'known');

export function projectInventoryColors(product: InventoryProduct): readonly InventoryDisplayColor[] {
  const colors = new Map<string, InventoryColorFit[]>();
  for (const g of product.colorFits) { const arr = colors.get(g.color.id); if (arr) arr.push(g); else colors.set(g.color.id, [g]); }
  const sizes = new Map(product.sizes.map(s => [s.id, s]));
  return [...colors.values()].map(groups => {
    const whs = new Map<string, { readonly group: InventoryColorFit; readonly row: InventoryRow }[]>();
    for (const g of groups) for (const r of g.rows) { const arr = whs.get(r.warehouse.id); if (arr) arr.push({ group: g, row: r }); else whs.set(r.warehouse.id, [{ group: g, row: r }]); }
    const rows: InventoryDisplayRow[] = [...whs.values()].map(parts => {
      const cells: Record<string, InventoryDisplayCell> = {};
      for (const [id, size] of sizes) Object.defineProperty(cells, id, { configurable: true, enumerable: true, get: () => {
        const list = parts.map(({ row }) => row.cells[id]!), t = totalOf(list);
        for (const c of list) if (c.skuId !== null && !c.skuId?.trim()) throw new TypeError('库存来源 SKU 身份缺失。');
        const sources = () => parts.map(({ group, row }): InventoryDisplaySource => ({ productId: product.id, color: group.color, fit: group.fit, warehouse: row.warehouse, size, cell: row.cells[id]! }));
        return t.unknownCells ? { state: 'unknown', knownQuantity: t.knownQuantity, unknownCells: t.unknownCells, get sources() { return sources(); } } : { state: 'known', quantity: t.knownQuantity, get sources() { return sources(); } };
      } });
      return { warehouse: parts[0]!.row.warehouse, cells, get total() { return sumTotals(parts.map(({ row }) => row.total)); }, sources: parts };
    });
    const sizeTotals: Record<string, StockTotal> = {};
    for (const id of sizes.keys()) Object.defineProperty(sizeTotals, id, { configurable: true, enumerable: true, get: () => sumTotals(groups.map(g => g.sizeTotals[id]!)) });
    return { color: groups[0]!.color, fit: null, rows, sources: groups, sizeTotals, get total() { return sumTotals(groups.map(g => g.total)); } };
  });
}
export const inventorySourceRowVisible = (row: InventoryRow) => Boolean(row.total.unknownCells || row.total.knownQuantity !== '0' || Object.values(row.cells).some(c => c.state === 'unknown' || c.state === 'known' && c.quantity !== '0'));
export type IndependentTotalState = { readonly phase: 'idle' | 'loading' | 'error' } | { readonly phase: 'ready'; readonly total: StockTotal };
export function createIndependentInventoryTotal(scope: ReadScope, reader: InventoryReader, update: (result: IndependentTotalState) => void, onError: (error: unknown) => void) {
  let current: AbortController | null = null;
  const cancel = () => { const old = current; current = null; old?.abort(); };
  return { reset() { cancel(); update({ phase: 'idle' }); }, cancel, async start(parameters: Readonly<InventoryParameters>) {
    if (!scope.active || !reader.readTotal) return; cancel(); const req = new AbortController(); current = req;
    const signal = AbortSignal.any([req.signal, scope.signal]), isCurrent = () => current === req && !signal.aborted;
    update({ phase: 'loading' });
    try { const total = await reader.readTotal({ parameters, signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: scope.entityId }); if (isCurrent()) update({ phase: 'ready', total }); }
    catch (error) { if (isCurrent()) { update({ phase: 'error' }); onError(error); } } finally { if (current === req) current = null; }
  } };
}
export function inventoryMatrixDimensions(s: { readonly supplier: boolean; readonly fit: boolean; readonly sizeGroup: boolean; readonly season: boolean; readonly sizeDescription: boolean }) {
  const compact = !s.supplier && !s.fit && !s.sizeGroup && !s.season && !s.sizeDescription, fixedColumns = [compact ? 148 : 300, 116, 152, 76, 70] as const;
  return { compact, fixedColumns, fixedWidth: fixedColumns.reduce((sum, w) => sum + w, 0), minimumSizeWidth: compact ? 68 : 76 };
}
export const inventoryOutputLimits=Object.freeze({rows:50000,cells:1000000,rowBytes:64*1024*1024,xmlBytes:128*1024*1024,zipBytes:32*1024*1024});
export class InventoryOutputTooLargeError extends Error{constructor(){super('当前结果行数过多，请缩小筛选范围后再导出或打印。');this.name='InventoryOutputTooLargeError';}}
function utf8Bytes(s:string):number{let b=0;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c<0x80)b++;else if(c<0x800)b+=2;else if(c>=0xd800&&c<=0xdbff&&i+1<s.length&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){b+=4;i++;}else b+=3;}return b;}
function jsonRowBytes(row:readonly string[]):number{
 let b=row.length>1?row.length+1:2;
 for(let r=0;r<row.length;r++){const s=row[r]!;b+=2;for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c<0x80)b+=c===0x22||c===0x5c?2:c<0x20?(c===8||c===9||c===10||c===12||c===13?2:6):1;else if(c<0x800)b+=2;else if(c>=0xd800&&c<=0xdbff){const n=i+1<s.length?s.charCodeAt(i+1):0;if(n>=0xdc00&&n<=0xdfff){b+=4;i++;}else b+=6;}else b+=c>=0xdc00&&c<=0xdfff?6:3;}}
 return b;
}
export class InventoryOutputBudget{
 #rows=0;#cells=0;#rowBytes=0;#xmlBytes=0;#zipBytes=0;
 reserveRow(row:readonly string[]):void{this.#rows++;this.#cells+=row.length;this.#rowBytes+=jsonRowBytes(row);if(this.#rows>inventoryOutputLimits.rows||this.#cells>inventoryOutputLimits.cells||this.#rowBytes>inventoryOutputLimits.rowBytes)throw new InventoryOutputTooLargeError();}
 reserveXml(xml:string):void{this.#xmlBytes+=utf8Bytes(xml);if(this.#xmlBytes>inventoryOutputLimits.xmlBytes)throw new InventoryOutputTooLargeError();}
 reserveZip(bytes:number):void{this.#zipBytes+=bytes;if(this.#zipBytes>inventoryOutputLimits.zipBytes)throw new InventoryOutputTooLargeError();}
}
export function assertInventoryDownloadSize(bytes:number):void{if(bytes>inventoryOutputLimits.zipBytes)throw new InventoryOutputTooLargeError();}
export function assertQuantity(value: string): void {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(value)) throw new TypeError('库存数量必须是明确的整数文本。');
}
export function totalOf(cells: readonly StockCell[]): StockTotal {
  let known = 0n, unknownCells = 0;
  for (const c of cells) {
    if (c?.state === 'known') { assertQuantity(c.quantity); known += BigInt(c.quantity); }
    else if (c?.state === 'unknown' && c.skuId?.trim()) unknownCells++;
    else throw new TypeError('库存数据未完整核实，不能按零发布。');
  }
  return { knownQuantity: String(known), completeness: unknownCells ? 'incomplete' : 'complete', unknownCells };
}
export function formatQuantity(value: string): string { assertQuantity(value); return value.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
export function cellLabel(cell: { readonly state: 'known'; readonly quantity: string } | { readonly state: 'unknown'; readonly skuId: string } | { readonly state: 'unknown'; readonly knownQuantity: string; readonly unknownCells: number }): string {
  return cell.state === 'known' ? formatQuantity(cell.quantity) : 'knownQuantity' in cell ? totalLabel({ knownQuantity: cell.knownQuantity, unknownCells: cell.unknownCells, completeness: 'incomplete' }) : '未知';
}
function assertTotal(t: StockTotal): void {
  if (!t || !Number.isSafeInteger(t.unknownCells) || t.unknownCells < 0 || (t.unknownCells === 0 ? t.completeness !== 'complete' : t.completeness !== 'incomplete')) throw new TypeError('库存汇总完整性未核实，不能发布部分结果。');
  assertQuantity(t.knownQuantity);
}
export function totalLabel(t: StockTotal): string { assertTotal(t); return t.completeness === 'complete' ? formatQuantity(t.knownQuantity) : `已知 ${formatQuantity(t.knownQuantity)}（${t.unknownCells}格未知）`; }
export function sumTotals(totals: readonly StockTotal[]): StockTotal {
  for (const t of totals) assertTotal(t);
  const unknownCells = totals.reduce((s, t) => s + t.unknownCells, 0);
  if (!Number.isSafeInteger(unknownCells)) throw new TypeError('库存未知格数超出范围。');
  return { knownQuantity: String(totals.reduce((s, t) => s + BigInt(t.knownQuantity), 0n)), unknownCells, completeness: unknownCells ? 'incomplete' : 'complete' };
}
export function assertInventoryViewPage(data: InventoryPageView, p: Readonly<InventoryParameters>): void {
  if (!data || data.page !== p.page || data.pageSize !== p.pageSize || !Number.isSafeInteger(data.exactTotalProducts) || data.exactTotalProducts < 0 || !Array.isArray(data.products) || !data.readReference?.trim()) throw new TypeError('库存分页响应与已执行条件不一致。');
  if (data.allMatchesTotal !== undefined) assertTotal(data.allMatchesTotal);
}
export function assertInventoryPage(data: InventoryPage, p: Readonly<InventoryParameters>): void { assertTotal(data.allMatchesTotal); assertInventoryViewPage(data, p); }
export function createInventoryViewQuery(scope: ReadScope, reader: InventoryReader): LatestQuery<InventoryParameters, InventoryPageView> {
  return new LatestQuery({ scope, execute: async read => { const d = reader.readPage ? await reader.readPage(read) : await reader.readInventory(read); assertInventoryViewPage(d, read.parameters); return d; } });
}
export function createInventoryQuery(scope: ReadScope, reader: InventoryReader): LatestQuery<InventoryParameters, InventoryPage> {
  return new LatestQuery({ scope, execute: async read => { const d = await reader.readInventory(read); assertInventoryPage(d, read.parameters); return d; } });
}
export const yintaiInventoryHeader = ['默认条形码', '款号', '商品名称', '系统货号', '存货分类', '零售价(主)', '颜色', '尺码', '现存量(主)', '主计量'] as const;
type Metadata = { readonly systemCode: string | null; readonly retailPrice: string | null; readonly barcodes: ReadonlyMap<string, string> };
export function* yintaiProductRows(product: InventoryProduct, details: Metadata): Generator<readonly string[]> {
  const buckets = new Map<string, { readonly barcode: string; readonly color: string; readonly size: string; sum: bigint; unknown: boolean }>();
  for (const g of product.colorFits) {
    const skuBySize = new Map(g.skus?.map(e => [e.sizeId, e.skuId]) ?? []);
    for (const size of product.sizes) {
      let skuId = skuBySize.get(size.id), sum = 0n, unknown = false;
      for (const row of g.rows) {
        const cell = row.cells[size.id]; if (!cell) continue;
        if (cell.skuId !== null) { if (skuId && skuId !== cell.skuId) throw new Error('库存规格身份不一致。'); skuId = cell.skuId; }
        if (cell.state === 'unknown') unknown = true; else sum += BigInt(cell.quantity);
      }
      if (!skuId) continue;
      const barcode = details.barcodes.get(skuId) ?? '', colorKey = g.color.id ?? g.color.label, key = barcode === '' ? `empty:${colorKey}\0${size.id}` : `sku:${skuId}`, existing = buckets.get(key);
      if (existing) { existing.sum += sum; if (unknown) existing.unknown = true; } else buckets.set(key, { barcode, color: g.color.label, size: size.label, sum, unknown });
    }
  }
  for (const item of buckets.values()) if (item.unknown || item.sum !== 0n) yield [item.barcode, product.code, product.name, details.systemCode ?? '', product.categoryLabel, details.retailPrice ?? '', item.color, item.size, item.unknown ? '未知' : item.sum.toString(), ''];
}
function hasExportableYintaiSku(product: InventoryProduct): boolean {
  for (const g of product.colorFits) {
    const skuBySize = new Map(g.skus?.map(e => [e.sizeId, e.skuId]) ?? []);
    for (const size of product.sizes) {
      let skuId = skuBySize.get(size.id), sum = 0n, unknown = false;
      for (const row of g.rows) {
        const cell = row.cells[size.id]; if (!cell) continue;
        if (cell.skuId !== null) { if (skuId && skuId !== cell.skuId) throw new Error('库存规格身份不一致。'); skuId = cell.skuId; }
        if (cell.state === 'unknown') unknown = true; else sum += BigInt(cell.quantity);
      }
      if (skuId && (unknown || sum !== 0n)) return true;
    }
  }
  return false;
}
function inlineMeta(p: InventoryProduct): Metadata | null {
  if (p.systemCode === undefined || p.retailPrice === undefined || !p.colorFits.every(g => g.skus?.every(s => s.mainBarcode !== undefined) && g.rows.every(r => Object.values(r.cells).every(c => c.skuId === null || g.skus!.some(s => s.skuId === c.skuId))))) return null;
  const barcodes = new Map<string, string>();
  for (const g of p.colorFits) for (const s of g.skus ?? []) if (s.mainBarcode) barcodes.set(s.skuId, s.mainBarcode);
  return { systemCode: p.systemCode, retailPrice: p.retailPrice, barcodes };
}
async function readFallbackMeta(p: InventoryProduct, read: Parameters<InventoryOutputReader['readOutput']>[0], pr: ProductFullPageReadOnlyReader): Promise<Metadata> {
  if (!pr.base || !pr.barcodes) throw new Error('银泰模板资料读取不可用。');
  read.signal.throwIfAborted();
  const entity = { ...read, entityId: p.id }, basics = await pr.base.read({ ...entity, parameters: { productId: p.id } });
  if (!basics || basics.productId !== p.id || basics.code !== p.code || basics.name !== p.name) throw new Error('商品资料已变化，请重新查询。');
  const barcodes = new Map<string, string>(), seen = new Set<string>();
  for (let page = 1, total = 0, version: number | undefined; ; page++) {
    read.signal.throwIfAborted();
    const res = await pr.barcodes.read({ ...entity, parameters: { productId: entityId('product', p.id), view: 'SKU', page, pageSize: 100 } });
    if (!res || !('kind' in res) || res.kind !== 'SKU_PAGE' || res.productId !== p.id || res.page !== page || (version !== undefined && (res.version !== version || res.totalSkus !== total))) throw new Error('条码资料已变化，请重试。');
    version = res.version; total = res.totalSkus;
    for (const s of res.items) { if (seen.has(s.skuId)) throw new Error('条码资料重复，请重试。'); seen.add(s.skuId); if (s.main?.enabled && s.main.kind === 'MAIN') barcodes.set(s.skuId, s.main.barcode); }
    if (seen.size === total) break;
    if (!res.items.length || seen.size > total) throw new Error('条码资料不完整，请重试。');
  }
  return { systemCode: basics.systemCode, retailPrice: basics.retailPrice, barcodes };
}
export async function* yintaiInventoryWorkbookRows(inventory: InventoryOutputReader, read: Parameters<InventoryOutputReader['readOutput']>[0], pr: ProductFullPageReadOnlyReader): AsyncGenerator<readonly string[]> {
  const budget = new InventoryOutputBudget();
  const emit = async function* (p: InventoryProduct) {
    const details = inlineMeta(p) ?? (!hasExportableYintaiSku(p) ? null : await readFallbackMeta(p, read, pr));
    if (details) for (const row of yintaiProductRows(p, details)) { read.signal.throwIfAborted(); budget.reserveRow(row); yield row; }
  };
  if (inventory.streamOutput) {
    let sawSummary = false, sawComplete = false;
    for await (const c of inventory.streamOutput(read)) {
      read.signal.throwIfAborted();
      if (c.kind === 'summary') { sawSummary = true; budget.reserveRow(yintaiInventoryHeader); yield yintaiInventoryHeader; }
      else if (c.kind === 'product') { if (!sawSummary) throw new Error('银泰导出流顺序无效。'); yield* emit(c.product); }
      else if (c.kind === 'complete') sawComplete = true;
    }
    if (!sawSummary || !sawComplete) throw new Error('银泰库存数据未完整读取，请重试。');
    return;
  }
  if (!pr.base || !pr.barcodes) throw new Error('银泰模板资料读取不可用。');
  const data = await inventory.readOutput(read);
  budget.reserveRow(yintaiInventoryHeader); yield yintaiInventoryHeader;
  for (const p of data.products) { read.signal.throwIfAborted(); yield* emit(p); }
}
const invalid = (): never => { throw new HttpQueryError('malformed-response', 'INVALID_INVENTORY_OUTPUT'); };
function wait<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(new HttpQueryError('aborted', 'OUTPUT_ABORTED')); };
    signal.addEventListener('abort', abort, { once: true });
    pending.then(v => { signal.removeEventListener('abort', abort); resolve(v); }, e => { signal.removeEventListener('abort', abort); reject(e); });
    if (signal.aborted) abort();
  });
}
function outputCheckpoint(signal: AbortSignal) {
  let started = performance.now(), ticks = 0;
  return (force = false): Promise<void> | undefined => {
    if (signal.aborted) throw new HttpQueryError('aborted', 'OUTPUT_ABORTED');
    if (!force && ((++ticks & 63) !== 0 || performance.now() - started < 16)) return undefined;
    return wait(new Promise<void>(r => setTimeout(r, 0)), signal).then(() => { started = performance.now(); if (signal.aborted) throw new HttpQueryError('aborted', 'OUTPUT_ABORTED'); });
  };
}
export function createInventoryOutputReader(options: HttpQueryOptions): InventoryOutputReader {
  const origin = new URL(options.origin), url = `${origin.origin}${options.basePath.replace(/\/$/, '')}/inventory/output/query`, timeoutMs = options.timeoutMs ?? 30_000;
  async function* streamOutput(read: Parameters<InventoryOutputReader['readOutput']>[0]): AsyncGenerator<InventoryOutputChunk> {
    const filter = Object.fromEntries((Object.keys(filterNames) as (keyof InventoryFilter)[]).map(k => [k, read.parameters[k].map(i => ({ id: i.id, label: i.label }))])) as unknown as InventoryFilter;
    let body: string;
    try { parseInventoryOutputQuery({ filter }); body = JSON.stringify({ filter }); } catch { throw new HttpQueryError('invalid-request', 'INVALID_INVENTORY_INPUT'); }
    const ctrl = new AbortController(), signal = AbortSignal.any([read.signal, ctrl.signal]), deadline = performance.now() + timeoutMs, checkpoint = outputCheckpoint(signal);
    let timedOut = false, reader: ReadableStreamDefaultReader<Uint8Array> | undefined, ended = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const active = () => { if (read.signal.aborted) throw new HttpQueryError('aborted', 'OUTPUT_ABORTED'); if (timedOut || performance.now() >= deadline) { timedOut = true; ctrl.abort(); throw new HttpQueryError('timeout', 'OUTPUT_TIMEOUT'); } if (signal.aborted) throw new HttpQueryError('aborted', 'OUTPUT_ABORTED'); };
    const cancel = () => { try { void reader?.cancel().catch(() => {}); } catch {} };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      active();
      const pending = Promise.resolve().then(() => { active(); return options.fetch(url, { method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json' }, body, signal }); });
      void pending.then(r => { if (signal.aborted) void r.body?.cancel().catch(() => {}); }, () => {});
      const res = await wait(pending, signal); active();
      if (res.status !== 200) {
        void res.body?.cancel().catch(() => {});
        const kinds = { 400: 'invalid-request', 401: 'unauthenticated', 403: 'forbidden', 408: 'aborted', 413: 'too-large', 415: 'invalid-request', 503: 'unavailable' } as const;
        throw new HttpQueryError(kinds[res.status as keyof typeof kinds] ?? 'http', 'INVENTORY_OUTPUT_REJECTED', res.status);
      }
      if (res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-ndjson' || !res.body) { void res.body?.cancel().catch(() => {}); return invalid(); }
      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let summary: Omit<InventoryOutputData, 'products'> | null = null, complete = false, emitted = 0, sumKnown = 0n, sumUnknown = 0, yieldedFirstProduct = false;
      const seenProducts = new Set<string>(), seenSkus = new Map<string, string>(), seenCoords = new Map<string, string>(), whById = new Map<string, string>(), whByLabel = new Map<string, string>();
      const consume = (parts: readonly Uint8Array[], bytes: number): InventoryOutputChunk | undefined => {
        active(); if (complete || !bytes) return invalid();
        const buf = parts.length === 1 ? parts[0]! : (() => { const j = new Uint8Array(bytes); let off = 0; for (let i = 0; i < parts.length; i++) { j.set(parts[i]!, off); off += parts[i]!.byteLength; } return j; })();
        let val: Record<string, unknown>;
        try { val = JSON.parse(decoder.decode(buf)) as Record<string, unknown>; } catch { return invalid(); }
        if (val.kind === 'summary' && !summary) {
          if (typeof val.readReference !== 'string' || !val.readReference.trim() || !Number.isSafeInteger(val.exactTotalProducts) || (val.exactTotalProducts as number) < 0 || !Array.isArray(val.warehouseLabels)) return invalid();
          try { assertTotal(val.allMatchesTotal as StockTotal); } catch { return invalid(); }
          summary = { readReference: val.readReference, exactTotalProducts: val.exactTotalProducts as number, warehouseLabels: val.warehouseLabels as string[], allMatchesTotal: val.allMatchesTotal as StockTotal };
          return { kind: 'summary', ...summary };
        }
        if (val.kind === 'product' && summary) {
          let product: InventoryProduct;
          try { product = inventoryProductResponse(val.product, filter, summary.warehouseLabels); } catch { return invalid(); }
          if (seenProducts.has(product.id)) return invalid();
          seenProducts.add(product.id);
          for (const g of product.colorFits) for (const r of g.rows) {
            const pL = whById.get(r.warehouse.id), pI = whByLabel.get(r.warehouse.label);
            if ((pL !== undefined && pL !== r.warehouse.label) || (pI !== undefined && pI !== r.warehouse.id)) return invalid();
            whById.set(r.warehouse.id, r.warehouse.label); whByLabel.set(r.warehouse.label, r.warehouse.id);
            try { const rt = totalOf(Object.values(r.cells)); if (rt.knownQuantity !== r.total.knownQuantity || rt.unknownCells !== r.total.unknownCells) return invalid(); } catch { return invalid(); }
            for (const [sid, cell] of Object.entries(r.cells)) if (cell.skuId) {
              const coord = `${product.id}|${g.color.id}|${g.fit.id}|${sid}`, prevC = seenSkus.get(cell.skuId), prevS = seenCoords.get(coord);
              if ((prevC && prevC !== coord) || (prevS && prevS !== cell.skuId)) return invalid();
              seenSkus.set(cell.skuId, coord); seenCoords.set(coord, cell.skuId);
            }
          }
          sumKnown += BigInt(product.total.knownQuantity); sumUnknown += product.total.unknownCells;
          emitted++; return { kind: 'product', product };
        }
        if (val.kind === 'complete' && summary) {
          const mt = val.allMatchesTotal as StockTotal | undefined;
          if (val.readReference === summary.readReference && val.emittedProducts === emitted && emitted === summary.exactTotalProducts && val.exactTotalProducts === summary.exactTotalProducts && mt?.knownQuantity === summary.allMatchesTotal.knownQuantity && mt?.unknownCells === summary.allMatchesTotal.unknownCells && mt?.completeness === summary.allMatchesTotal.completeness && String(sumKnown) === summary.allMatchesTotal.knownQuantity && sumUnknown === summary.allMatchesTotal.unknownCells) { complete = true; return undefined; }
        }
        return invalid();
      };
      let parts: Uint8Array[] = [], bytes = 0;
      for (;;) {
        const part = await wait(reader.read(), signal); active();
        if (part.done) { ended = true; break; }
        for (let start = 0; start < part.value.byteLength;) {
          const nl = part.value.indexOf(10, start), end = nl === -1 ? part.value.byteLength : nl, frag = part.value.subarray(start, end);
          bytes += frag.byteLength; if (bytes > INVENTORY_OUTPUT_FRAME_MAX_BYTES.product) throw new HttpQueryError('too-large', 'INVENTORY_OUTPUT_FRAME_TOO_LARGE');
          if (frag.byteLength) parts.push(frag);
          if (nl === -1) break;
          const chunk = consume(parts, bytes); parts = []; bytes = 0; start = nl + 1; if (chunk) yield chunk;
          if (!yieldedFirstProduct && chunk?.kind === 'product') { yieldedFirstProduct = true; await checkpoint(true); } else await checkpoint();
          active();
        }
      }
      if (bytes) { const chunk = consume(parts, bytes); if (chunk) yield chunk; }
      active(); if (!summary || !complete) return invalid();
      yield { kind: 'complete', ...(summary as Omit<InventoryOutputData, 'products'>) };
    } catch (e) { active(); if (e instanceof HttpQueryError) throw e; throw new HttpQueryError('network', 'INVENTORY_OUTPUT_FAILED'); }
    finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); if (!ended) cancel(); try { reader?.releaseLock(); } catch {} }
  }
  return Object.freeze({ streamOutput, async readOutput(read): Promise<InventoryOutputData> {
    let summary: Omit<InventoryOutputData, 'products'> | null = null, committed = false; const products: InventoryProduct[] = [];
    try { for await (const c of streamOutput(read)) { if (c.kind === 'summary') { const { kind: _, ...d } = c; summary = d; } else if (c.kind === 'product') products.push(c.product); else committed = true; } if (!summary || !committed) return invalid(); return Object.freeze({ ...summary, products: Object.freeze(products) }); }
    finally { if (!committed) products.length = 0; }
  } } satisfies InventoryOutputReader);
}

const HTML_ESCAPE_RE = /[&<>"']/;
const escape = (v: string) => HTML_ESCAPE_RE.test(v) ? v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!) : v;
const filterNames = { products: '商品', categories: '商品分类', warehouses: '仓库', suppliers: '供应商', fits: '版型', seasons: '季节' };
export function inventoryOutputScope(filter: InventoryFilter, data: Pick<InventoryOutputData, 'warehouseLabels'>, showSupplier = true): string {
  return (Object.keys(filterNames) as (keyof InventoryFilter)[]).filter(k => showSupplier || k !== 'suppliers').map(k => {
    const labels = k === 'warehouses' ? data.warehouseLabels : filter[k].map(i => i.label);
    return `${filterNames[k]}：${labels.length ? labels.join('、') : k === 'warehouses' ? '无可用仓库' : '全部'}`;
  }).join(' · ');
}
const sectionKey = (p: InventoryProduct) => { let k = `${p.sizeGroup.id.length}:${p.sizeGroup.id}`; for (let i = 0; i < p.sizes.length; i++) { const s = p.sizes[i]!; k += `|${s.id.length}:${s.id}:${s.label.length}:${s.label}`; } return k; };
function sections(data: InventoryOutputData): readonly (readonly InventoryProduct[])[] {
  const groups = new Map<string, InventoryProduct[]>();
  for (const p of data.products) { const k = sectionKey(p), arr = groups.get(k); if (arr) arr.push(p); else groups.set(k, [p]); }
  return [...groups.values()];
}
const colors = (p: InventoryProduct, s: InventoryDisplaySettings) => s.fit ? p.colorFits : projectInventoryColors(p);
const outputTotal = (t: StockTotal) => t.completeness === 'complete' ? t.knownQuantity : `已知 ${t.knownQuantity}（${t.unknownCells}格未知）`;
const printTotalCell = (t: StockTotal) => t.completeness === 'complete' ? (t.knownQuantity === '0' ? '' : t.knownQuantity) : outputTotal(t);
const outputCell = (c: StockCell | InventoryDisplayCell) => c.state === 'known' ? (c.quantity === '0' ? '' : c.quantity) : 'knownQuantity' in c ? outputTotal({ knownQuantity: c.knownQuantity, unknownCells: c.unknownCells, completeness: 'incomplete' }) : '未知';
const workbookSectionHeader = (p: InventoryProduct, s: InventoryDisplaySettings): readonly (readonly string[])[] => [[p.sizeGroup.label], ['货号', '商品名称', ...(s.fit ? ['版型'] : []), '颜色', '仓库', ...p.sizes.map(z => z.label)]];
const reportRowVisible = (r: ReturnType<typeof colors>[number]['rows'][number]) => 'sources' in r ? r.sources.some(({ row }) => inventorySourceRowVisible(row)) : inventorySourceRowVisible(r);
function* workbookProductRows(p: InventoryProduct, s: InventoryDisplaySettings): Generator<readonly string[]> {
  for (const g of colors(p, s)) for (const r of g.rows) if (reportRowVisible(r)) yield [p.code, p.name, ...(s.fit ? [g.fit?.label ?? ''] : []), g.color.label, r.warehouse.label, ...p.sizes.map(z => outputCell(r.cells[z.id]!))];
}
function* workbookRows(data: InventoryOutputData, filter: InventoryFilter, s: InventoryDisplaySettings, showSupplier: boolean): Generator<readonly string[]> {
  yield ['奈爵服饰 库存状况']; yield ['查询范围', inventoryOutputScope(filter, data, showSupplier)];
  for (const ps of sections(data)) { yield* workbookSectionHeader(ps[0]!, s); for (const p of ps) yield* workbookProductRows(p, s); }
}
export const inventoryWorkbookRows = (data: InventoryOutputData, filter: InventoryFilter, s: InventoryDisplaySettings, showSupplier = true): readonly (readonly string[])[] => Array.from(workbookRows(data, filter, s, showSupplier));
export async function* inventoryWorkbookRowsStream(reader: InventoryOutputReader, read: Parameters<InventoryOutputReader['readOutput']>[0], s: InventoryDisplaySettings): AsyncGenerator<readonly string[]> {
  if (!reader.streamOutput) throw new HttpQueryError('not-implemented', 'INVENTORY_OUTPUT_STREAM_NOT_CONFIGURED');
  const cp = outputCheckpoint(read.signal), budget = new InventoryOutputBudget(), groups = new Map<string, (readonly string[])[]>();
  let summary: Omit<InventoryOutputData, 'products'> | null = null, complete = false;
  try {
    for await (const c of reader.streamOutput(read)) {
      await cp();
      if (c.kind === 'summary') { const { kind: _, ...d } = c; summary = d; continue; }
      if (c.kind === 'complete') { complete = true; continue; }
      if (!summary) return invalid();
      const p = c.product, k = sectionKey(p); let grp = groups.get(k);
      if (!grp) { grp = []; groups.set(k, grp); for (const r of workbookSectionHeader(p, s)) { budget.reserveRow(r); grp.push(r); await cp(); } }
      for (const r of workbookProductRows(p, s)) { budget.reserveRow(r); grp.push(r); await cp(); }
    }
    if (!summary || !complete) return invalid(); await cp();
    const h = ['奈爵服饰 库存状况'], sr = ['查询范围', inventoryOutputScope(read.parameters, summary, canViewProductSupplier(read.identity))];
    budget.reserveRow(h); budget.reserveRow(sr); yield h; yield sr;
    for (const [k, rows] of groups) { for (let i = 0; i < rows.length; i++) { await cp(); const row = rows[i]!; rows[i] = []; yield row; } rows.length = 0; groups.delete(k); }
  } finally { for (const r of groups.values()) r.length = 0; groups.clear(); }
}
export async function createInventoryPrintHtmlStream(reader: InventoryOutputReader, read: Parameters<InventoryOutputReader['readOutput']>[0], s: InventoryDisplaySettings): Promise<string> {
  if (!reader.streamOutput) throw new HttpQueryError('not-implemented', 'INVENTORY_OUTPUT_STREAM_NOT_CONFIGURED');
  const budget = new InventoryOutputBudget(), cp = outputCheckpoint(read.signal), groups = new Map<string, { head: string; parts: string[] }>(), emptyRows = new Map<number, readonly string[]>();
  let summary: Omit<InventoryOutputData, 'products'> | null = null, complete = false, detailRows = 0;
  try {
    for await (const c of reader.streamOutput(read)) {
      await cp(); if (c.kind === 'summary') { const { kind: _, ...d } = c; summary = d; continue; } if (c.kind === 'complete') { complete = true; continue; } if (!summary) return invalid();
      const p = c.product, k = sectionKey(p), frags = printTables({ ...summary, products: [p] }, s), first = frags.next(); if (first.done) return invalid();
      let grp = groups.get(k); if (!grp) { budget.reserveXml(first.value); grp = { head: first.value, parts: [] }; groups.set(k, grp); }
      const rowLen = p.sizes.length + 4; let emptyRow = emptyRows.get(rowLen); if (!emptyRow) { emptyRow = Array.from({ length: rowLen }, () => ''); emptyRows.set(rowLen, emptyRow); }
      let prev: string | null = null, next = frags.next();
      while (!next.done) { if (prev !== null) { budget.reserveRow(emptyRow); budget.reserveXml(prev); grp.parts.push(prev); } prev = next.value; await cp(); next = frags.next(); }
      detailRows += next.value;
    }
    if (!summary || !complete) return invalid();
    const parts: string[] = [];
    for (const [k, grp] of groups) { parts.push(grp.head, grp.parts.join(''), '</tbody></table></section>'); grp.parts.length = 0; groups.delete(k); await cp(); }
    const showSupplier = canViewProductSupplier(read.identity);
    budget.reserveXml(printDocument(summary, read.parameters, detailRows, '', showSupplier));
    const html = printDocument(summary, read.parameters, detailRows, parts.join(''), showSupplier); parts.length = 0; await cp(); return html;
  } finally { for (const g of groups.values()) g.parts.length = 0; groups.clear(); }
}
function* printTables(data: InventoryOutputData, s: InventoryDisplaySettings): Generator<string, number> {
  let detailRows = 0;
  for (const products of sections(data)) {
    const first = products[0]!;
    const agg = (p: InventoryProduct, label: string, kind: string, totals: Readonly<Record<string, StockTotal>>, total: StockTotal) => `<tr class="mx-${kind}"><td class="mx-product">${escape(label)}</td><td class="mx-color"></td><td class="mx-warehouse"></td>${p.sizes.map(z => `<td>${escape(printTotalCell(totals[z.id]!))}</td>`).join('')}<td class="mx-total-cell">${escape(printTotalCell(total))}</td></tr>`;
    yield `<section class="mx-section" data-size-system="${escape(first.sizeGroup.id)}"><h3${s.sizeDescription ? '' : ' hidden'}>${escape(first.sizeGroup.label)} <small>${first.sizes.map(z => escape(z.label)).join(' / ')}</small></h3><table class="mx-table"><colgroup><col style="width:19%"><col style="width:8%"><col style="width:10%">${first.sizes.map(() => `<col style="width:${57 / first.sizes.length}%">`).join('')}<col style="width:6%"></colgroup><thead><tr><th class="mx-product">款号／商品名称</th><th class="mx-color">颜色</th><th class="mx-warehouse">仓库</th>${first.sizes.map(z => `<th data-size-id="${escape(z.id)}">${escape(z.label)}</th>`).join('')}<th class="mx-total-cell">合计</th></tr></thead><tbody>`;
    for (const p of products) {
      for (const g of colors(p, s)) {
        const rows = g.rows.filter(reportRowVisible); if (!rows.length) continue;
        for (const r of rows) { detailRows++; yield `<tr data-inventory-product="${escape(p.id)}"><td class="mx-product"><div class="mx-product-identity"><strong>${escape(p.code)}</strong><span title="${escape(p.name)}">${escape(p.name)}</span></div></td><td class="mx-color"><div class="mx-indent"><span class="mx-fold-spacer"></span>${escape(g.color.label)}</div></td><td class="mx-warehouse"><div class="mx-indent"><span class="mx-fold-spacer"></span>${escape(r.warehouse.label)}</div></td>${p.sizes.map(z => { const v = outputCell(r.cells[z.id]!); return `<td class="${v === '' ? 'mx-zero' : v.startsWith('-') ? 'minus' : ''}">${escape(v)}</td>`; }).join('')}<td class="mx-total-cell">${escape(printTotalCell(r.total))}</td></tr>`; }
        if (s.subtotal) yield agg(p, '颜色小计', 'subtotal', g.sizeTotals, g.total);
      }
      if (s.total) yield agg(p, '商品合计', 'total', p.sizeTotals, p.total);
    }
    yield `</tbody></table></section>`;
  }
  return detailRows;
}
function printDocument(data: Omit<InventoryOutputData, 'products'>, filter: InventoryFilter, detailRows: number, tables: string, showSupplier: boolean): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>库存状况打印</title><style>@page{size:A4 landscape;margin:9mm}body{font:11px Arial,"PingFang SC",sans-serif;color:#263440}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{padding:4px;overflow-wrap:break-word;border:1px solid #dce1e5;text-align:right}th{background:#f3f5f7}thead{display:table-header-group}tr{break-inside:avoid}.mx-product,.mx-color,.mx-warehouse,.mx-sum-label{text-align:left}.mx-product strong{white-space:nowrap}.mx-product span{display:block}.mx-color,.mx-warehouse{word-break:keep-all}.mx-meta{display:block;color:#52616f}.mx-section h3{font-size:12px}.mx-section{break-inside:auto;margin-bottom:12px}.mx-subtotal,.mx-total{background:#f3f5f7}small{font-weight:normal}</style></head><body><h1>库存状况</h1><p>${escape(inventoryOutputScope(filter, data, showSupplier))}</p><p>共 ${detailRows} 条数据行 · 全量库存 ${escape(outputTotal(data.allMatchesTotal))}。遵循颜色小计、商品合计及尺码组说明设置；打印全部展开。</p>${tables}</body></html>`;
}
export function createInventoryPrintHtml(data: InventoryOutputData, filter: InventoryFilter, s: InventoryDisplaySettings, showSupplier = true): string {
  const it = printTables(data, s), parts: string[] = []; let n = it.next(); while (!n.done) { parts.push(n.value); n = it.next(); } return printDocument(data, filter, n.value, parts.join(''), showSupplier);
}
export class SelectionBudgetError extends Error { constructor(maximum: number) { super(`最多${maximum}项，当前选择已保留。`); } }
export function assertSelectionBudget(value: readonly Selection[] | null, maximum: number): void { if (value && new Set(value.map(i => i.id)).size > maximum) throw new SelectionBudgetError(maximum); }
export function pasteCodes(raw: string, maximum: number, maxLength: number): string[] { if (new TextEncoder().encode(raw).byteLength > 65536) throw new Error('一次粘贴的内容太多，请分批粘贴，当前选择已保留。'); const codes = [...new Set(raw.split(/[\s,，;；、]+/).filter(Boolean))]; if (codes.length > maximum) throw new SelectionBudgetError(maximum); if (codes.some(code => code.length > maxLength || /[\u0000-\u001f\u007f]/.test(code))) throw new Error('款号长度或字符不符合查询要求，当前选择已保留。'); return codes; }
export const ALL_FILTER_VALUE = '__inventory_all__';
export type FilterChoice = Selection & { readonly disabled?: boolean };
export const sanitizeFilterSearch = (raw: string, maxLength: number): string => raw.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maxLength);
export function toggleFilterItem(current: readonly Selection[] | null, item: FilterChoice, maxSelections = Infinity): readonly Selection[] | null {
  if (item.disabled) return current;
  const list = current ?? [];
  if (list.some(entry => entry.id === item.id)) { const next = list.filter(entry => entry.id !== item.id); return next.length > 0 ? next : null; }
  const next = [...list, { id: item.id, label: item.label }]; assertSelectionBudget(next, maxSelections); return next;
}
export function areAllMatchedSelected(current: readonly Selection[] | null, matched: readonly FilterChoice[]): boolean {
  const enabled = matched.filter(i => !i.disabled); if (enabled.length === 0 || !current || current.length === 0) return false;
  const selectedIds = new Set(current.map(i => i.id)); return enabled.every(i => selectedIds.has(i.id));
}
export function selectAllMatchedItems(current: readonly Selection[] | null, matched: readonly FilterChoice[], maxSelections = Infinity): readonly Selection[] | null {
  const enabled = matched.filter(i => !i.disabled); if (enabled.length === 0) return current;
  const merged = new Map<string, Selection>((current ?? []).map(e => [e.id, e]));
  for (const item of enabled) if (!merged.has(item.id)) merged.set(item.id, { id: item.id, label: item.label });
  const next = [...merged.values()]; assertSelectionBudget(next, maxSelections); return next.length > 0 ? next : null;
}
export function deselectAllMatchedItems(current: readonly Selection[] | null, matched: readonly FilterChoice[]): readonly Selection[] | null {
  if (!current || current.length === 0) return null;
  const ids = new Set(matched.filter(i => !i.disabled).map(i => i.id)); if (ids.size === 0) return current;
  const next = current.filter(i => !ids.has(i.id)); return next.length > 0 ? next : null;
}
export function toggleAllMatchedItems(current: readonly Selection[] | null, matched: readonly FilterChoice[], maxSelections = Infinity): readonly Selection[] | null {
  const enabled = matched.filter(i => !i.disabled); if (enabled.length === 0) return current;
  return areAllMatchedSelected(current, enabled) ? deselectAllMatchedItems(current, enabled) : selectAllMatchedItems(current, enabled, maxSelections);
}
export function orderPinnedFilterItems<T extends FilterChoice>(items: readonly T[], selected: readonly Selection[], pinnedIds: ReadonlySet<string>): readonly (T | Selection)[] {
  const byId = new Map<string, T | Selection>(items.map(i => [i.id, i]));
  for (const item of selected) if (!byId.has(item.id)) byId.set(item.id, item);
  const ordered: (T | Selection)[] = [], seen = new Set<string>();
  for (const item of selected) if (pinnedIds.has(item.id) && !seen.has(item.id)) { const row = byId.get(item.id); if (row) { ordered.push(row); seen.add(item.id); } }
  for (const id of pinnedIds) if (!seen.has(id)) { const row = byId.get(id); if (row) { ordered.push(row); seen.add(id); } }
  for (const item of items) if (!seen.has(item.id)) { ordered.push(item); seen.add(item.id); }
  return ordered;
}
