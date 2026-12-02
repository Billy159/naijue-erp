import { entityId } from '../../../../packages/domain/src/values.ts';
import type { InventoryOutputReader, InventoryProduct } from './contracts.ts';
import type { ProductFullPageReadOnlyReader } from '../products/product-page-contracts.ts';
import { InventoryOutputBudget } from './output-budget.ts';

export const yintaiInventoryHeader = ['默认条形码','款号','商品名称','系统货号','存货分类','零售价(主)','颜色','尺码','现存量(主)','主计量'] as const;
type Metadata = { readonly systemCode: string | null; readonly retailPrice: string | null; readonly barcodes: ReadonlyMap<string,string> };
/** One row per actual SKU. Keep leading barcode zeroes and separate FIT SKUs;
 * warehouse totals are scoped by the already-authorized inventory result. */
export function* yintaiProductRows(product: InventoryProduct, details: Metadata): Generator<readonly string[]> {
  for (const group of product.colorFits) {
    const skuBySize = new Map(group.skus?.map(entry => [entry.sizeId, entry.skuId]) ?? []);
    for (const size of product.sizes) {
      let skuId: string | undefined = skuBySize.get(size.id), sum = 0n, unknown = false;
      for (const row of group.rows) {
        const cell = row.cells[size.id];
        if (!cell || cell.state === 'not-applicable') continue;
        if (skuId && skuId !== cell.skuId) throw new Error('库存规格身份不一致。');
        skuId = cell.skuId;
        if (cell.state === 'unknown') unknown = true; else sum += BigInt(cell.quantity);
      }
      if (skuId) yield [details.barcodes.get(skuId) ?? '',product.code,product.name,details.systemCode ?? '',product.categoryLabel,details.retailPrice ?? '',group.color.label,size.label,unknown?'未知':sum.toString(),''];
    }
  }
}

export async function* yintaiInventoryWorkbookRows(
  inventory: InventoryOutputReader, read: Parameters<InventoryOutputReader['readOutput']>[0], productReader: ProductFullPageReadOnlyReader,
): AsyncGenerator<readonly string[]> {
  if (!productReader.base || !productReader.barcodes) throw new Error('银泰模板资料读取不可用。');
  const data = await inventory.readOutput(read);
  const budget = new InventoryOutputBudget();
  budget.reserveRow(yintaiInventoryHeader);
  yield yintaiInventoryHeader;
  for (const product of data.products) {
    read.signal.throwIfAborted();
    const entity = { ...read, entityId: product.id };
    const basics = await productReader.base.read({ ...entity, parameters: { productId: product.id } });
    if (!basics || basics.productId !== product.id || basics.code !== product.code || basics.name !== product.name) throw new Error('商品资料已变化，请重新查询。');
    const barcodes = new Map<string,string>(), seen = new Set<string>();
    let total = 0, version: number | undefined;
    for (let page=1;;page++) {
      read.signal.throwIfAborted();
      const result = await productReader.barcodes.read({ ...entity, parameters: { productId: entityId("product",product.id), view: 'SKU', page, pageSize: 100 } });
      if (!result || !('kind' in result) || result.kind !== 'SKU_PAGE' || result.productId !== product.id || result.page !== page
        || (version !== undefined && (result.version !== version || result.totalSkus !== total))) throw new Error('条码资料已变化，请重试。');
      version=result.version;total=result.totalSkus;
      for (const sku of result.items) {
        if (seen.has(sku.skuId)) throw new Error('条码资料重复，请重试。');
        seen.add(sku.skuId);
        if(sku.main?.enabled && sku.main.kind==='MAIN')barcodes.set(sku.skuId,sku.main.barcode);
      }
      if (seen.size === total) break;
      if (!result.items.length || seen.size > total) throw new Error('条码资料不完整，请重试。');
    }
    for (const group of product.colorFits) {
      for (const entry of group.skus ?? []) if (!seen.has(entry.skuId)) throw new Error('库存与条码规格不一致，请重新查询。');
      for (const row of group.rows) {
        for (const cell of Object.values(row.cells)) if (cell.state !== 'not-applicable' && !seen.has(cell.skuId)) {
          throw new Error('库存与条码规格不一致，请重新查询。');
        }
      }
    }
    const rows = yintaiProductRows(product,{systemCode:basics.systemCode,retailPrice:basics.retailPrice,barcodes});
    for (const row of rows) { read.signal.throwIfAborted(); budget.reserveRow(row); yield row; }
  }
}
