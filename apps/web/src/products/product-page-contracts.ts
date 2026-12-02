import type { ProductEditorMediaReader } from './product-editor-contracts.ts';
import type { DictionaryBrowserReader } from '../product-settings/size-groups/contracts.ts';
import type { RouteStylesheet } from '../application/contracts.ts';
import type { ProductReadOnlyReader, ProductParameters } from '../inventory/product-contracts.ts';
import type { QueryRead } from '../loading/latest-query.ts';
import type { ProductBarcodeQuery, ProductBarcodeQueryResult, ProductDetailsPageQuery, ProductPriceDetails, ProductWarehouseStockPage, ProductStockOverviewQuery, ProductStockOverviewResult } from '../../../../packages/application/src/product-details-query-ports.ts';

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
export interface ProductFullPageConfiguration {
  readonly stylesheet: RouteStylesheet;
  readonly allowedTabs: readonly ProductReadOnlyPageTab[];
  readonly initialTab: ProductReadOnlyPageTab;
  readonly reader: ProductFullPageReadOnlyReader;
}
export function existingProductFullPageReader(reader: ProductReadOnlyReader): ProductFullPageReadOnlyReader {
  return { base: { read: read => reader.readProductBasics(read) }, specs: { read: read => reader.readProductSpecifications(read) },
    images: { read: read => reader.readProductImages(read), readImage: read => reader.readProductImage(read) } };
}
export function productPageTabAvailable(reader: ProductFullPageReadOnlyReader, tab: ProductReadOnlyPageTab): boolean {
  return !!reader[tab];
}
