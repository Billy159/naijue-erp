import { createLazyV2Page } from './lazy-page.tsx';

export const TransferPageV2 = createLazyV2Page(() => import('../pages/transfer/TransferPageV2.tsx').then(m => m.TransferPageV2));
export const SalesPageV2 = createLazyV2Page(() => import('../pages/sales/SalesPageV2.tsx').then(m => m.SalesPageV2));
export const PurchasePageV2 = createLazyV2Page(() => import('../pages/purchase/PurchasePageV2.tsx').then(m => m.PurchasePageV2));
