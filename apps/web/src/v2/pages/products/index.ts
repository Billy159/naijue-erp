import type { ComponentType } from 'react';
import type { V2RegisteredPageProps, V2RegisteredRoute } from '../../app/registry.ts';
import { BarcodeSchemesPageV2, ProductCategoriesPageV2, ProductSettingsPageV2 } from './CataloguePagesV2.tsx';
import { ProductsPageV2 } from './ProductsPageV2.tsx';
import { PRODUCTS_V2_ROUTE_SPECS, type ProductsRouteKey } from './routes-core.ts';

const COMPONENTS: Readonly<Record<ProductsRouteKey, ComponentType<V2RegisteredPageProps<any>>>> = {
  products: ProductsPageV2,
  'product-categories': ProductCategoriesPageV2,
  'product-settings': ProductSettingsPageV2,
  'barcode-schemes': BarcodeSchemesPageV2,
};

export const PRODUCTS_V2_ROUTES: readonly V2RegisteredRoute[] = PRODUCTS_V2_ROUTE_SPECS.map(spec => ({
  ...spec,
  component: COMPONENTS[spec.key],
}));

export * from './routes-core.ts';
export { ProductsPageV2, ProductCategoriesPageV2, ProductSettingsPageV2, BarcodeSchemesPageV2 };
