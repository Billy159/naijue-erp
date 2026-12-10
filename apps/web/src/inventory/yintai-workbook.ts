import { entityId } from '../../../../packages/domain/src/values.ts';
import type { InventoryOutputReader, InventoryProduct } from './contracts.ts';
import type { ProductFullPageReadOnlyReader } from '../products/product-page-contracts.ts';
import { InventoryOutputBudget } from './output-budget.ts';

export const yintaiInventoryHeader = ['默认条形码','款号','商品名称','系统货号','存货分类','零售价(主)','颜色','尺码','现存量(主)','主计量'] as const;
type Metadata = { readonly systemCode: string | null; readonly retailPrice: string | null; readonly barcodes: ReadonlyMap<string,string> };
export function* yintaiProductRows(product: InventoryProduct, details: Metadata): Generator<readonly string[]> {
  type Bucket = { readonly barcode: string; readonly color: string; readonly size: string; sum: bigint; unknown: boolean };
  const buckets = new Map<string, Bucket>();
  for (const group of product.colorFits) {
    const skuBySize = new Map(group.skus?.map(entry => [entry.sizeId, entry.skuId]) ?? []);
    for (const size of product.sizes) {
      let skuId: string | undefined = skuBySize.get(size.id), sum = 0n, unknown = false;
      for (const row of group.rows) {
        const cell = row.cells[size.id];
        if (!cell) continue;
        if (cell.skuId !== null) { if (skuId && skuId !== cell.skuId) throw new Error('库存规格身份不一致。'); skuId = cell.skuId; }
        if (cell.state === 'unknown') unknown = true; else sum += BigInt(cell.quantity);
      }
      if (!skuId) continue;
      const barcode = details.barcodes.get(skuId) ?? '';
      const colorKey = group.color.id ?? group.color.label;
      const key = barcode === '' ? `empty:${colorKey}\0${size.id}` : `sku:${skuId}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.sum += sum;
        if (unknown) existing.unknown = true;
      } else {
        buckets.set(key, { barcode, color: group.color.label, size: size.label, sum, unknown });
      }
    }
  }
  for (const item of buckets.values()) {
    if (item.unknown || item.sum !== 0n) {
      yield [item.barcode, product.code, product.name, details.systemCode ?? '', product.categoryLabel, details.retailPrice ?? '', item.color, item.size, item.unknown ? '未知' : item.sum.toString(), ''];
    }
  }
}

function inlineProductMetadata(product: InventoryProduct): Metadata | null {
  if (product.systemCode === undefined || product.retailPrice === undefined || !product.colorFits.every(g => {
    if (!g.skus?.every(s => s.mainBarcode !== undefined)) return false;
    const ids = new Set(g.skus.map(s => s.skuId));
    return g.rows.every(r => Object.values(r.cells).every(c => c.skuId === null || ids.has(c.skuId)));
  })) return null;
  const barcodes = new Map<string, string>();
  for (const g of product.colorFits) for (const s of g.skus ?? []) if (s.mainBarcode) barcodes.set(s.skuId, s.mainBarcode);
  return { systemCode: product.systemCode, retailPrice: product.retailPrice, barcodes };
}
export async function readYintaiBarcodeMap(productId: string, read: { readonly signal: AbortSignal; readonly identity: Parameters<InventoryOutputReader['readOutput']>[0]['identity']; readonly routeInstanceId: string }, productReader: ProductFullPageReadOnlyReader): Promise<{ readonly barcodes: ReadonlyMap<string, string>; readonly seen: ReadonlySet<string> }> {
  if (!productReader.barcodes) throw new Error('银泰模板资料读取不可用。');
  const entity = { ...read, entityId: productId }, barcodes = new Map<string, string>(), seen = new Set<string>();
  for (let page = 1, total = 0, version: number | undefined; ; page++) {
    read.signal.throwIfAborted();
    const result = await productReader.barcodes.read({ ...entity, parameters: { productId: entityId("product", productId), view: 'SKU', page, pageSize: 100 } });
    if (!result || !('kind' in result) || result.kind !== 'SKU_PAGE' || result.productId !== productId || result.page !== page || (version !== undefined && (result.version !== version || result.totalSkus !== total))) throw new Error('条码资料已变化，请重试。');
    version = result.version; total = result.totalSkus;
    for (const sku of result.items) {
      if (seen.has(sku.skuId)) throw new Error('条码资料重复，请重试。'); seen.add(sku.skuId);
      let code = sku.main?.enabled && sku.main.kind === 'MAIN' ? sku.main.barcode : sku.firstConfirmedOld?.enabled ? sku.firstConfirmedOld.barcode : undefined;
      for (let bp = 1; !code && sku.confirmedOldCount > 1; bp++) { read.signal.throwIfAborted(); const rec = await productReader.barcodes.read({ ...entity, parameters: { productId: entityId("product", productId), skuId: entityId("sku", sku.skuId), page: bp, pageSize: 100 } }); if (!rec || 'kind' in rec || rec.productId !== productId || rec.version !== version) throw new Error('条码资料已变化，请重试。'); code = rec.items.find(x => x.kind === 'CONFIRMED_OLD' && x.enabled)?.barcode; if (code || bp * rec.pageSize >= rec.total || !rec.items.length) break; }
      if (code) barcodes.set(sku.skuId, code);
    }
    if (seen.size === total) break;
    if (!result.items.length || seen.size > total) throw new Error('条码资料不完整，请重试。');
  }
  return { barcodes, seen };
}
async function readFallbackProductMetadata(product: InventoryProduct, read: Parameters<InventoryOutputReader['readOutput']>[0], productReader: ProductFullPageReadOnlyReader): Promise<Metadata> {
  if (!productReader.base || !productReader.barcodes) throw new Error('银泰模板资料读取不可用。');
  read.signal.throwIfAborted();
  const basics = await productReader.base.read({ ...read, entityId: product.id, parameters: { productId: product.id } });
  if (!basics || basics.productId !== product.id || basics.code !== product.code || basics.name !== product.name) throw new Error('商品资料已变化，请重新查询。');
  const { barcodes, seen } = await readYintaiBarcodeMap(product.id, read, productReader);
  for (const g of product.colorFits) { for (const e of g.skus ?? []) if (!seen.has(e.skuId)) throw new Error('库存与条码规格不一致，请重新查询。'); for (const r of g.rows) for (const c of Object.values(r.cells)) if (c.skuId !== null && !seen.has(c.skuId)) throw new Error('库存与条码规格不一致，请重新查询。'); }
  return { systemCode: basics.systemCode, retailPrice: basics.retailPrice, barcodes };
}
function hasExportableYintaiSku(product: InventoryProduct): boolean {
  for (const group of product.colorFits) {
    const skuBySize = new Map(group.skus?.map(entry => [entry.sizeId, entry.skuId]) ?? []);
    for (const size of product.sizes) {
      let skuId: string | undefined = skuBySize.get(size.id), sum = 0n, unknown = false;
      for (const row of group.rows) {
        const cell = row.cells[size.id];
        if (!cell) continue;
        if (cell.skuId !== null) { if (skuId && skuId !== cell.skuId) throw new Error('库存规格身份不一致。'); skuId = cell.skuId; }
        if (cell.state === 'unknown') unknown = true; else sum += BigInt(cell.quantity);
      }
      if (skuId && (unknown || sum !== 0n)) return true;
    }
  }
  return false;
}
export async function* yintaiInventoryWorkbookRows(inventory: InventoryOutputReader, read: Parameters<InventoryOutputReader['readOutput']>[0], productReader: ProductFullPageReadOnlyReader): AsyncGenerator<readonly string[]> {
  const budget = new InventoryOutputBudget();
  const emitProduct = async function* (product: InventoryProduct) {
    const inline = inlineProductMetadata(product);
    const details = inline ?? (!hasExportableYintaiSku(product) ? null : await readFallbackProductMetadata(product, read, productReader));
    if (details) for (const row of yintaiProductRows(product, details)) { read.signal.throwIfAborted(); budget.reserveRow(row); yield row; }
  };
  if (inventory.streamOutput) {
    let sawSummary = false, sawComplete = false;
    for await (const chunk of inventory.streamOutput(read)) {
      read.signal.throwIfAborted();
      if (chunk.kind === 'summary') { sawSummary = true; budget.reserveRow(yintaiInventoryHeader); yield yintaiInventoryHeader; }
      else if (chunk.kind === 'product') { if (!sawSummary) throw new Error('银泰导出流顺序无效。'); yield* emitProduct(chunk.product); }
      else if (chunk.kind === 'complete') sawComplete = true;
    }
    if (!sawSummary || !sawComplete) throw new Error('银泰库存数据未完整读取，请重试。');
    return;
  }
  if (!productReader.base || !productReader.barcodes) throw new Error('银泰模板资料读取不可用。');
  const data = await inventory.readOutput(read);
  budget.reserveRow(yintaiInventoryHeader); yield yintaiInventoryHeader;
  for (const product of data.products) { read.signal.throwIfAborted(); yield* emitProduct(product); }
}
