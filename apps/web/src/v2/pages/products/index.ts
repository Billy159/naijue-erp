import type { ComponentType } from 'react';
import { createLazyV2Page } from '../../app/lazy-page.tsx';
import type { V2RegisteredPageProps, V2RegisteredRoute } from '../../app/registry.ts';
import { PRODUCTS_V2_ROUTE_SPECS, type ProductsRouteKey } from './routes-core.ts';

const ProductsPageV2 = createLazyV2Page(() => import('./ProductsPageV2.tsx').then(m => m.ProductsPageV2));
const ProductCategoriesPageV2 = createLazyV2Page(() => import('./CataloguePagesV2.tsx').then(m => m.ProductCategoriesPageV2));
const ProductSettingsPageV2 = createLazyV2Page(() => import('./CataloguePagesV2.tsx').then(m => m.ProductSettingsPageV2));
const BarcodeSchemesPageV2 = createLazyV2Page(() => import('./CataloguePagesV2.tsx').then(m => m.BarcodeSchemesPageV2));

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
