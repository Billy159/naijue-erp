import { lazy, type ComponentType } from 'react';
import type { AuthenticationPrincipal } from '../../authentication/contracts.ts';
import type { ProductionHostConfiguration } from '../../production-host/configuration.ts';
import { PRODUCTS_V2_ROUTES } from '../pages/products/index.ts';
import { SETTINGS_V2_ROUTES } from '../pages/settings/index.ts';
import { FINANCE_V2_ROUTES } from '../pages/finance/index.ts';
import type { TransferRouteState } from '../pages/transfer/TransferPageV2.tsx';
import {
  formatInventoryRouteHash,
  parseInventoryRouteHash,
  type InventoryRouteState,
} from '../pages/inventory/preferences.ts';
import type { SalesRouteState } from '../pages/sales/SalesPageV2.tsx';
import type { PurchaseRouteState } from '../pages/purchase/PurchasePageV2.tsx';
import { parsePurchaseSubRouteHash } from '../pages/purchase/model.ts';
import type { DispatchRouteState } from '../pages/dispatch/DispatchPageV2.tsx';
import { formatDispatchRouteHash, parseDispatchRouteHash } from '../pages/dispatch/model.ts';
import type { ReplenishRouteState } from '../pages/replenish/ReplenishPageV2.tsx';
import type { SalesPerformanceRouteState } from '../pages/sales-performance/SalesPerformancePageV2.tsx';
import { formatSalesPerformanceRouteHash, parseSalesPerformanceRouteHash } from '../pages/sales-performance/core.ts';
import {
  formatLabelPrintingRouteHash,
  parseLabelPrintingRouteHash,
  type LabelPrintingRouteState,
} from '../pages/labels/labels-core.ts';
import { createLazyV2Page } from './lazy-page.tsx';
import type { V2Session } from './runtime.ts';

const TransferPageV2 = createLazyV2Page(() => import('../pages/transfer/TransferPageV2.tsx').then(m => m.TransferPageV2));
const InventoryPageV2 = createLazyV2Page(() => import('../pages/inventory/InventoryPageV2.tsx').then(m => m.InventoryPageV2));
const DispatchPageV2 = createLazyV2Page(() => import('../pages/dispatch/DispatchPageV2.tsx').then(m => m.DispatchPageV2));
const SalesPageV2 = createLazyV2Page(() => import('../pages/sales/SalesPageV2.tsx').then(m => m.SalesPageV2));
const PurchasePageV2 = createLazyV2Page(() => import('../pages/purchase/PurchasePageV2.tsx').then(m => m.PurchasePageV2));
const LabelPrintingPageV2 = createLazyV2Page(() => import('../pages/labels/index.ts').then(m => m.LabelPrintingPageV2));
const ReplenishPageV2 = createLazyV2Page(() => import('../pages/replenish/ReplenishPageV2.tsx').then(m => m.ReplenishPageV2));
const SalesPerformancePageV2 = createLazyV2Page(() => import('../pages/sales-performance/SalesPerformancePageV2.tsx').then(m => m.SalesPerformancePageV2));
import {
  canAccessRoute,
  createDocumentRoutePrompts,
  formatDocumentSubRouteHash,
  parseDocumentSubRouteHash,
  type V2LeaveGuard,
  type V2RouteDefinition,
} from './route-registry-core.ts';

export interface V2RegisteredPageProps<TRouteState = unknown> {
  readonly session: V2Session;
  readonly principal: AuthenticationPrincipal;
  readonly configuration: ProductionHostConfiguration;
  readonly initialRoute: TRouteState;
  readonly registerLeaveGuard?: (fn: V2LeaveGuard) => void;
  readonly onRouteChange: (next: TRouteState) => void;
}

export type V2RegisteredRoute<TRouteState = any> = V2RouteDefinition<
  TRouteState,
  ComponentType<V2RegisteredPageProps<TRouteState>>
>;

/**
 * Multi-page registry for the standalone `/v2/` workbench.
 * To add a new module (e.g. purchase, sales), implement its page under `apps/web/src/v2/pages/<module>/`
 * and append a single entry here — no changes to `V2App.tsx` are required.
 */
export const V2_ROUTE_REGISTRY: readonly V2RegisteredRoute[] = [
  {
    key: 'transfer',
    label: '调拨单',
    defaultHash: '#transfer',
    matchPath: path => path === 'transfer' || path.startsWith('transfer/'),
    parseHash: (rawHash): TransferRouteState => parseDocumentSubRouteHash('transfer', rawHash),
    formatHash: (state: TransferRouteState) => formatDocumentSubRouteHash('transfer', state),
    canAccess: subject => canAccessRoute('transfer', subject),
    prompts: createDocumentRoutePrompts('调拨单'),
    component: TransferPageV2,
  },
  {
    key: 'inventory',
    label: '库存状况表',
    defaultHash: '#inventory',
    matchPath: path => path === 'inventory',
    parseHash: (rawHash): InventoryRouteState => parseInventoryRouteHash(rawHash),
    formatHash: (state: InventoryRouteState) => formatInventoryRouteHash(state),
    canAccess: subject => canAccessRoute('inventory', subject),
    prompts: createDocumentRoutePrompts('库存状况表'),
    component: InventoryPageV2,
  },
  {
    key: 'dispatch-reference',
    label: '货品分析',
    defaultHash: '#dispatch-reference',
    matchPath: path => path === 'dispatch-reference',
    parseHash: (rawHash): DispatchRouteState => parseDispatchRouteHash(rawHash),
    formatHash: (state: DispatchRouteState) => formatDispatchRouteHash(state),
    canAccess: subject => canAccessRoute('dispatch-reference', subject),
    prompts: createDocumentRoutePrompts('货品分析'),
    component: DispatchPageV2,
  },
  {
    key: 'sales',
    label: '销货单',
    defaultHash: '#sales',
    matchPath: path => path === 'sales' || path.startsWith('sales/'),
    parseHash: (rawHash): SalesRouteState => parseDocumentSubRouteHash('sales', rawHash),
    formatHash: (state: SalesRouteState) => formatDocumentSubRouteHash('sales', state),
    canAccess: subject => canAccessRoute('sales', subject),
    prompts: createDocumentRoutePrompts('销货单'),
    component: SalesPageV2,
  },
  {
    key: 'purchase',
    label: '进货单',
    defaultHash: '#purchase',
    matchPath: path => path === 'purchase' || path.startsWith('purchase/'),
    parseHash: (rawHash): PurchaseRouteState => parsePurchaseSubRouteHash(rawHash),
    formatHash: (state: PurchaseRouteState) => formatDocumentSubRouteHash('purchase', state),
    canAccess: subject => canAccessRoute('purchase', subject),
    prompts: createDocumentRoutePrompts('进货单'),
    component: PurchasePageV2,
  },
  ...PRODUCTS_V2_ROUTES,
  {
    key: 'label-printing',
    label: '标签打印',
    defaultHash: '#label-printing',
    matchPath: path => path === 'label-printing',
    parseHash: (rawHash): LabelPrintingRouteState => parseLabelPrintingRouteHash(rawHash),
    formatHash: (state: LabelPrintingRouteState) => formatLabelPrintingRouteHash(state),
    canAccess: subject => canAccessRoute('label-printing', subject),
    prompts: {
      documentLabel: '标签打印配置',
      leaveTitle: '号型配置还没保存',
      leaveBody: '刚才修改的号型配置还没保存，直接离开会丢失，要继续吗？',
      passwordTitle: '修改密码前先确认',
      passwordBody: '当前还有未保存的号型配置修改，将先关闭当前抽屉并打开修改密码窗口，刚才改的内容会丢失，要继续吗？',
      logoutTitle: '退出登录前先确认',
      logoutBody: '当前还有未保存的号型配置修改，退出后会丢失，要继续退出吗？',
      forbiddenMessage: '当前账号无权使用标签打印。',
    },
    component: LabelPrintingPageV2,
  },
  ...FINANCE_V2_ROUTES,
  {
    key: 'replenish',
    label: '补货表',
    defaultHash: '#replenish',
    matchPath: path => path === 'replenish' || path.startsWith('replenish/'),
    parseHash: (rawHash): ReplenishRouteState => parseDocumentSubRouteHash('replenish', rawHash),
    formatHash: (state: ReplenishRouteState) => formatDocumentSubRouteHash('replenish', state),
    canAccess: subject => canAccessRoute('replenish', subject),
    prompts: createDocumentRoutePrompts('补货表'),
    component: ReplenishPageV2,
  },
  {
    key: 'sales-performance',
    label: '业绩报告',
    defaultHash: '#sales-performance',
    matchPath: path => path === 'sales-performance',
    parseHash: (rawHash): SalesPerformanceRouteState => parseSalesPerformanceRouteHash(rawHash),
    formatHash: (state: SalesPerformanceRouteState) => formatSalesPerformanceRouteHash(state),
    canAccess: subject => canAccessRoute('sales-performance', subject),
    prompts: createDocumentRoutePrompts('业绩报告'),
    component: SalesPerformancePageV2,
  },
  ...SETTINGS_V2_ROUTES,
];
