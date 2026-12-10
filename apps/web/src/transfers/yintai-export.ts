import type { ReadScope } from '../loading/read-scope.ts';
import type { ProductFullPageReadOnlyReader } from '../products/product-page-contracts.ts';
import { readYintaiBarcodeMap, yintaiInventoryHeader } from '../inventory/yintai-workbook.ts';
import type { TransferDetailDto } from './contracts.ts';
export interface YintaiProductMetadata { readonly code: string | null; readonly name: string | null; readonly systemCode: string | null; readonly categoryLabel: string | null; readonly retailPrice: string | null; readonly barcodes: ReadonlyMap<string, string>; readonly seenSkus?: ReadonlySet<string> }
const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
export const transferYintaiFilename = (details: readonly TransferDetailDto[]) => details.length === 1 ? `调拨单银泰模板-${details[0]!.document.header.number.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100)}.xlsx` : `调拨单银泰模板-合并${details.length}张-${ymdFmt.format(new Date()).replace(/-/g, '')}.xlsx`;
export function buildTransferYintaiRows(details: readonly TransferDetailDto[], metaByProduct: ReadonlyMap<string, YintaiProductMetadata>): readonly (readonly string[])[] {
  const buckets = new Map<string, { barcode: string; code: string; name: string; systemCode: string; categoryLabel: string; retailPrice: string; color: string; size: string; sum: bigint }>();
  for (const detail of details) {
    const skuById = new Map(detail.catalog.skus.map(s => [s.skuId, s])), sizeMap = new Map<string, string>();
    for (const g of detail.catalog.sizeGroups) for (const m of g.members) sizeMap.set(`${g.sizeGroupId}\0${m.sizeId}`, m.name);
    for (const line of detail.document.lines) {
      const qty = BigInt(line.quantity); if (qty === 0n) continue;
      const sku = skuById.get(line.skuId), productId = sku?.productId ?? null, meta = productId ? metaByProduct.get(productId) : undefined;
      const barcode = meta?.seenSkus?.has(line.skuId) ? (meta.barcodes.get(line.skuId) ?? '') : ((meta?.barcodes.get(line.skuId) ?? '') || (line.snapshot.barcode ?? '')), code = sku?.productCode ?? meta?.code ?? line.snapshot.productCode ?? '', name = sku?.productName ?? meta?.name ?? line.snapshot.productName ?? '', color = sku?.colorName ?? line.snapshot.colorName ?? '', size = (sku ? sizeMap.get(`${sku.sizeGroupId}\0${sku.sizeId}`) : undefined) ?? line.snapshot.sizeName ?? '';
      const key = sku ? `sku:${line.skuId}` : (barcode !== '' ? `barcode:${barcode}\0${code}\0${color}\0${size}` : `empty:${code}\0${color}\0${line.snapshot.fitName ?? ''}\0${size}`);
      const existing = buckets.get(key);
      if (existing) existing.sum += qty; else buckets.set(key, { barcode, code, name, systemCode: meta?.systemCode ?? '', categoryLabel: meta?.categoryLabel ?? '', retailPrice: meta?.retailPrice ?? '', color, size, sum: qty });
    }
  }
  return [yintaiInventoryHeader, ...[...buckets.values()].filter(i => i.sum !== 0n).map(i => [i.barcode, i.code, i.name, i.systemCode, i.categoryLabel, i.retailPrice, i.color, i.size, i.sum.toString(), ''])];
}
export async function runConcurrent<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => { while (next < items.length) { const i = next++; results[i] = await worker(items[i]!, i); } }));
  return results;
}
export async function createTransferYintaiWorkbook(details: readonly TransferDetailDto[], scope: ReadScope, reader: ProductFullPageReadOnlyReader, signal: AbortSignal, createWorkbook?: (rows: readonly (readonly string[])[], signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>) {
  if (!details.length) throw new Error('请至少选择一张调拨单。'); if (details.some(d => d.document.header.status === 'VOID')) throw new Error('已作废单据不支持导出银泰模版。'); if (!reader.base || !reader.barcodes) throw new Error('银泰模板资料读取不可用。'); signal.throwIfAborted();
  const productIds = new Set<string>(); for (const d of details) { const skuById = new Map(d.catalog.skus.map(s => [s.skuId, s])); for (const l of d.document.lines) { if (BigInt(l.quantity) === 0n) continue; const s = skuById.get(l.skuId); if (s) productIds.add(s.productId); } }
  const readCtx = { signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId };
  const entries = await runConcurrent([...productIds], 4, async pid => { const basics = await reader.base!.read({ ...readCtx, entityId: pid, parameters: { productId: pid } }); const barcodeInfo = basics ? await readYintaiBarcodeMap(pid, readCtx, reader) : { barcodes: new Map<string, string>(), seen: new Set<string>() }; return [pid, { code: basics?.code ?? null, name: basics?.name ?? null, systemCode: basics?.systemCode ?? null, categoryLabel: basics?.categoryLabel ?? null, retailPrice: basics?.retailPrice ?? null, barcodes: barcodeInfo.barcodes, seenSkus: barcodeInfo.seen }] as const; });
  signal.throwIfAborted();
  const rows = buildTransferYintaiRows(details, new Map(entries)), build = createWorkbook ?? (async (r, sig) => (await import('../components/document-output.tsx')).createWorkbookRowsAsync(r, { signal: sig }));
  return { filename: transferYintaiFilename(details), bytes: await build(rows, signal), dataRowCount: Math.max(0, rows.length - 1) };
}
export function assertTransferDetailsUnchanged(expected: readonly { readonly documentId: string; readonly version: number; readonly number: string }[], details: readonly TransferDetailDto[]): void {
  for (let i = 0; i < expected.length; i++) { const e = expected[i]!, h = details[i]?.document.header; if (!h || h.status === 'VOID' || h.version !== e.version) throw new Error(`单据 ${e.number} 状态或内容已更新，已自动刷新列表，请核对后重新选择导出。`); }
}
export function triggerXlsxDownload(bytes: Uint8Array<ArrayBuffer>, filename: string): void { let url: string | null = null; try { url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); const link = document.createElement('a'); link.href = url; link.download = filename; link.hidden = true; document.body.append(link); try { link.click(); } finally { link.remove(); } const done = url; setTimeout(() => URL.revokeObjectURL(done), 1000); url = null; } finally { if (url) URL.revokeObjectURL(url); } }
