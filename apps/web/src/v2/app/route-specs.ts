import type { LabelKind } from '../../../../../packages/application/src/label-printing-ports.ts';
import type { PerformancePeriodMode } from '../../../../../packages/application/src/sales-performance-ports.ts';
import type { FinanceCategoryKind, FinancePartyKind } from '../../../../../packages/domain/src/finance.ts';
import { beijingDateIso } from '../../../../../packages/domain/src/values.ts';
import type { Selection } from '../../inventory/contracts.ts';
import type { PartyKind } from '../../parties/contracts.ts';
import type { PaymentSettingsKind } from '../../payment-settings/contracts.ts';
import type { ProductSettingTab } from '../../product-settings/size-groups/contracts.ts';
import type { StoreSettingsKind } from '../../settings/stores/contracts.ts';
import {
  canAccessRoute,
  type DocumentSubRouteState,
  type V2RouteDefinition,
  type V2UnsavedPrompts,
} from './route-registry-core.ts';

function splitHash(raw: string): { path: string; params: URLSearchParams } {
  const clean = raw.replace(/^#/, '');
  const qIndex = clean.indexOf('?');
  const path = (qIndex >= 0 ? clean.slice(0, qIndex) : clean).replace(/^\/+/, '');
  const params = new URLSearchParams(qIndex >= 0 ? clean.slice(qIndex + 1) : '');
  return { path, params };
}

export interface InventoryRouteState { readonly mode: 'list'; readonly productContext?: Selection }
export function parseInventoryRouteHash(rawHash: string): InventoryRouteState {
  const params = splitHash(rawHash).params;
  const productId = (params.get('productId') ?? '').trim();
  if (!productId) return { mode: 'list' };
  return { mode: 'list', productContext: { id: productId, label: (params.get('productLabel') ?? productId).trim() || productId } };
}
export function formatInventoryRouteHash(state: InventoryRouteState): string {
  if (!state.productContext?.id) return '#inventory';
  const params = new URLSearchParams({ productId: state.productContext.id });
  if (state.productContext.label && state.productContext.label !== state.productContext.id) params.set('productLabel', state.productContext.label);
  return `#inventory?${params.toString()}`;
}

export function parsePurchaseSubRouteHash(rawHash: string): DocumentSubRouteState {
  const { path } = splitHash(rawHash);
  if (path === 'purchase/new') return { mode: 'create' };
  const match = /^purchase\/(?:view|edit)\/(.+)$/.exec(path);
  if (match?.[1]) {
    try { const id = decodeURIComponent(match[1]); if (id) return { mode: 'view', id }; } catch { return { mode: 'list' }; }
  }
  return { mode: 'list' };
}

export type DispatchRouteState = { readonly mode: 'list' };
export const parseDispatchRouteHash = (_rawHash: string): DispatchRouteState => ({ mode: 'list' });
export const formatDispatchRouteHash = (_state: DispatchRouteState): string => '#dispatch-reference';

export interface SalesPerformanceRouteState { readonly mode: PerformancePeriodMode; readonly date: string }
function isValidIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
export function normalizePerformanceDate(mode: PerformancePeriodMode, rawDate: string | null | undefined, now: Date = new Date()): string {
  const t = (rawDate ?? '').trim();
  const c = /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : /^\d{4}-\d{2}$/.test(t) ? `${t}-01` : '';
  const safe = c && isValidIsoDate(c) ? c : beijingDateIso(now);
  return mode === 'MONTH' ? `${safe.slice(0, 7)}-01` : safe;
}
export function parseSalesPerformanceRouteHash(rawHash: string, now: Date = new Date()): SalesPerformanceRouteState {
  const p = splitHash(rawHash).params;
  const rm = (p.get('mode') ?? '').trim().toUpperCase();
  const mode: PerformancePeriodMode = rm === 'WEEK' ? 'WEEK' : rm === 'MONTH' ? 'MONTH' : 'DAY';
  return { mode, date: normalizePerformanceDate(mode, p.get('date'), now) };
}
export function formatSalesPerformanceRouteHash(state: SalesPerformanceRouteState): string {
  return `#sales-performance?mode=${state.mode}&date=${encodeURIComponent(normalizePerformanceDate(state.mode, state.date))}`;
}

export interface LabelPrintingRouteState { readonly productId: string | null; readonly labelKind: LabelKind | null }
export function parseLabelPrintingRouteHash(rawHash: string): LabelPrintingRouteState {
  const params = splitHash(rawHash).params;
  const rawId = params.get('productId')?.trim() ?? '';
  const rawKind = params.get('kind')?.trim().toUpperCase() ?? '';
  return { productId: rawId || null, labelKind: rawKind === 'PRICE_TAG' || rawKind === 'CARE_LABEL' ? rawKind : null };
}
export function formatLabelPrintingRouteHash(state: LabelPrintingRouteState): string {
  const params = new URLSearchParams();
  if (state.productId) params.set('productId', state.productId);
  if (state.labelKind && state.labelKind !== 'PRICE_TAG') params.set('kind', state.labelKind);
  const qs = params.toString();
  return qs ? `#label-printing?${qs}` : '#label-printing';
}

export type ProductsRouteKey = 'products' | 'product-categories' | 'product-settings' | 'barcode-schemes';
export type ProductsRouteState =
  | { readonly mode: 'list' }
  | { readonly mode: 'create' }
  | { readonly mode: 'view'; readonly id: string }
  | { readonly mode: 'edit'; readonly id: string };
export interface ProductCategoriesRouteState { readonly selectedId?: string }
export interface ProductSettingsRouteState { readonly tab: ProductSettingTab }
export interface BarcodeSchemesRouteState { readonly schemeId?: string }

export function createProductRoutePrompts(label: string): V2UnsavedPrompts {
  return {
    documentLabel: label,
    leaveTitle: `${label}有未保存修改`,
    leaveBody: '刚才改的内容还没保存，直接离开会丢失，要继续吗？',
    passwordTitle: '修改密码前先确认',
    passwordBody: `当前${label}还有未保存的内容，将先关闭当前编辑页并打开修改密码窗口，刚才改的内容会丢失，要继续吗？`,
    logoutTitle: '退出登录前先确认',
    logoutBody: `当前${label}还有未保存的内容，退出后会丢失，要继续退出吗？`,
    forbiddenMessage: `当前账号无权查看${label}。`,
  };
}

export function parseProductsHash(rawHash: string): ProductsRouteState {
  const { path } = splitHash(rawHash);
  if (path === 'products/new') return { mode: 'create' };
  if (path.startsWith('products/view/')) {
    try { const id = decodeURIComponent(path.slice('products/view/'.length)).trim(); if (id) return { mode: 'view', id }; } catch { return { mode: 'list' }; }
  }
  if (path.startsWith('products/edit/')) {
    try { const id = decodeURIComponent(path.slice('products/edit/'.length)).trim(); if (id) return { mode: 'edit', id }; } catch { return { mode: 'list' }; }
  }
  return { mode: 'list' };
}

export function formatProductsHash(state: ProductsRouteState): string {
  if (state.mode === 'create') return '#products/new';
  if (state.mode === 'view') return `#products/view/${encodeURIComponent(state.id)}`;
  if (state.mode === 'edit') return `#products/edit/${encodeURIComponent(state.id)}`;
  return '#products';
}

export function parseProductCategoriesHash(rawHash: string): ProductCategoriesRouteState {
  const selectedId = (splitHash(rawHash).params.get('id') ?? '').trim();
  return selectedId ? { selectedId } : {};
}
export function formatProductCategoriesHash(state: ProductCategoriesRouteState): string {
  return state.selectedId ? `#product-categories?id=${encodeURIComponent(state.selectedId)}` : '#product-categories';
}
export function parseProductSettingsHash(rawHash: string): ProductSettingsRouteState {
  const raw = splitHash(rawHash).params.get('tab');
  const tab: ProductSettingTab = raw === 'groups' || raw === 'fits' || raw === 'seasons' ? raw : 'colors';
  return { tab };
}
export function formatProductSettingsHash(state: ProductSettingsRouteState): string {
  return state.tab === 'colors' ? '#product-settings' : `#product-settings?tab=${state.tab}`;
}
export function parseBarcodeSchemesHash(rawHash: string): BarcodeSchemesRouteState {
  const schemeId = (splitHash(rawHash).params.get('id') ?? '').trim();
  return schemeId ? { schemeId } : {};
}
export function formatBarcodeSchemesHash(state: BarcodeSchemesRouteState): string {
  return state.schemeId ? `#barcode-schemes?id=${encodeURIComponent(state.schemeId)}` : '#barcode-schemes';
}

const makeProductSpec = <T,>(key: ProductsRouteKey, label: string, matchPath: (p: string) => boolean, parseHash: (h: string) => T, formatHash: (s: T) => string): Omit<V2RouteDefinition<T, null>, 'component'> & { readonly key: ProductsRouteKey; readonly component: null } => ({
  key, label, defaultHash: `#${key}`, matchPath, parseHash, formatHash,
  canAccess: subject => canAccessRoute(key, subject), prompts: createProductRoutePrompts(label), component: null,
});

export const PRODUCTS_V2_ROUTE_SPECS = [
  makeProductSpec('products', '商品信息', p => p === 'products' || p.startsWith('products/'), parseProductsHash, formatProductsHash),
  makeProductSpec('product-categories', '商品分类', p => p === 'product-categories', parseProductCategoriesHash, formatProductCategoriesHash),
  makeProductSpec('product-settings', '商品设置', p => p === 'product-settings', parseProductSettingsHash, formatProductSettingsHash),
  makeProductSpec('barcode-schemes', '条码方案', p => p === 'barcode-schemes', parseBarcodeSchemesHash, formatBarcodeSchemesHash),
] as const;

export type FinanceRouteKey = 'finance/bookkeeping' | 'finance/profit' | 'finance/reconciliation' | 'finance/accounts' | 'finance/payroll';
export type BookkeepingTab = 'expenses' | 'receipts' | 'transfers';
export type BookkeepingDocKind = 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME' | 'ACCOUNT_TRANSFER';
export interface BookkeepingRouteState { readonly tab: BookkeepingTab; readonly docId: string | null; readonly createKind: BookkeepingDocKind | null }
export interface ReconciliationRouteState { readonly tab: 'summary' | 'debts'; readonly partyKind: FinancePartyKind | null; readonly partyId: string | null }
export interface AccountsRouteState { readonly accountId: string | null }
export interface EmptyFinanceRouteState { readonly kind: 'default' }
export const createFinanceRoutePrompts = (label: string, itemLabel = '财务单据'): V2UnsavedPrompts => ({
  documentLabel: label, leaveTitle: `这张${itemLabel}还没保存`, leaveBody: '刚才填写的内容还没存，直接离开会丢失，要继续离开吗？',
  passwordTitle: '修改密码前先确认', passwordBody: `当前${itemLabel}还有未保存的内容，将先关闭当前编辑页并打开修改密码窗口，刚才改的内容会丢失，要继续吗？`,
  logoutTitle: '退出登录前先确认', logoutBody: `当前${itemLabel}还有未保存的内容，退出后会丢失，要继续退出吗？`, forbiddenMessage: `当前账号无权查看${label}。`,
});
const BK_PATH_MAP: Readonly<Record<string, BookkeepingRouteState>> = {
  'finance/bookkeeping/receipts': { tab: 'receipts', docId: null, createKind: null },
  'finance/bookkeeping/transfers': { tab: 'transfers', docId: null, createKind: null },
  'finance/bookkeeping/new/expense': { tab: 'expenses', docId: null, createKind: 'EXPENSE' },
  'finance/bookkeeping/new/payment': { tab: 'expenses', docId: null, createKind: 'PAYMENT' },
  'finance/bookkeeping/new/receipt': { tab: 'receipts', docId: null, createKind: 'RECEIPT' },
  'finance/bookkeeping/new/income': { tab: 'receipts', docId: null, createKind: 'OTHER_INCOME' },
  'finance/bookkeeping/new/transfer': { tab: 'transfers', docId: null, createKind: 'ACCOUNT_TRANSFER' },
};
const BK_CREATE_HASH: Readonly<Record<BookkeepingDocKind, string>> = {
  EXPENSE: '#finance/bookkeeping/new/expense', PAYMENT: '#finance/bookkeeping/new/payment',
  RECEIPT: '#finance/bookkeeping/new/receipt', OTHER_INCOME: '#finance/bookkeeping/new/income', ACCOUNT_TRANSFER: '#finance/bookkeeping/new/transfer',
};
export function parseBookkeepingHash(rawHash: string): BookkeepingRouteState {
  const { path } = splitHash(rawHash);
  if (BK_PATH_MAP[path]) return BK_PATH_MAP[path];
  if (path.startsWith('finance/bookkeeping/doc/')) {
    const rawId = path.slice('finance/bookkeeping/doc/'.length);
    if (rawId) { try { const id = decodeURIComponent(rawId); if (id) return { tab: 'expenses', docId: id, createKind: null }; } catch { /* fallback */ } }
  }
  return { tab: 'expenses', docId: null, createKind: null };
}
export function formatBookkeepingHash(s: BookkeepingRouteState): string {
  if (s.docId) return `#finance/bookkeeping/doc/${encodeURIComponent(s.docId)}`;
  if (s.createKind) return BK_CREATE_HASH[s.createKind];
  return s.tab === 'receipts' ? '#finance/bookkeeping/receipts' : s.tab === 'transfers' ? '#finance/bookkeeping/transfers' : '#finance/bookkeeping';
}
export function parseReconciliationHash(rawHash: string): ReconciliationRouteState {
  const { path } = splitHash(rawHash);
  if (path === 'finance/reconciliation/debts') return { tab: 'debts', partyKind: null, partyId: null };
  if (path.startsWith('finance/reconciliation/party/')) {
    const rest = path.slice('finance/reconciliation/party/'.length).split('/');
    const rawKind = rest[0], rawId = rest[1];
    if ((rawKind === 'SUPPLIER' || rawKind === 'CUSTOMER') && rawId) {
      try { const id = decodeURIComponent(rawId); if (id) return { tab: 'summary', partyKind: rawKind, partyId: id }; } catch { return { tab: 'summary', partyKind: null, partyId: null }; }
    }
  }
  return { tab: 'summary', partyKind: null, partyId: null };
}
export function formatReconciliationHash(s: ReconciliationRouteState): string {
  if (s.partyKind && s.partyId) return `#finance/reconciliation/party/${s.partyKind}/${encodeURIComponent(s.partyId)}`;
  return s.tab === 'debts' ? '#finance/reconciliation/debts' : '#finance/reconciliation';
}
export function parseAccountsHash(rawHash: string): AccountsRouteState {
  const { path } = splitHash(rawHash);
  if (path.startsWith('finance/accounts/ledger/')) {
    const rawId = path.slice('finance/accounts/ledger/'.length);
    if (rawId) { try { const id = decodeURIComponent(rawId); if (id) return { accountId: id }; } catch { return { accountId: null }; } }
  }
  return { accountId: null };
}
export function formatAccountsHash(s: AccountsRouteState): string {
  return s.accountId ? `#finance/accounts/ledger/${encodeURIComponent(s.accountId)}` : '#finance/accounts';
}
const parseEmptyFinance = (): EmptyFinanceRouteState => ({ kind: 'default' });
export type PayrollTab = 'sheet' | 'summary' | 'staff';
export interface PayrollRouteState { readonly tab: PayrollTab }
export function parsePayrollHash(rawHash: string): PayrollRouteState {
  const { path, params } = splitHash(rawHash);
  const seg = path.startsWith('finance/payroll/') ? path.slice('finance/payroll/'.length) : '';
  const raw = params.get('tab') ?? seg;
  const tab: PayrollTab = raw === 'summary' || raw === 'staff' ? raw : 'sheet';
  return { tab };
}
export function formatPayrollHash(s: PayrollRouteState): string { return s.tab === 'sheet' ? '#finance/payroll' : `#finance/payroll?tab=${s.tab}`; }
export const FINANCE_V2_ROUTE_SPECS: readonly (Omit<V2RouteDefinition<any, null>, 'component'> & { readonly key: FinanceRouteKey; readonly component: null })[] = [
  { key: 'finance/bookkeeping', label: '财务记账', defaultHash: '#finance/bookkeeping', matchPath: p => p === 'finance' || p === 'finance/bookkeeping' || p.startsWith('finance/bookkeeping/'), parseHash: parseBookkeepingHash, formatHash: formatBookkeepingHash, canAccess: s => canAccessRoute('finance/bookkeeping', s), prompts: createFinanceRoutePrompts('财务记账', '财务单据'), component: null },
  { key: 'finance/profit', label: '经营利润表', defaultHash: '#finance/profit', matchPath: p => p === 'finance/profit', parseHash: parseEmptyFinance, formatHash: () => '#finance/profit', canAccess: s => canAccessRoute('finance/profit', s), prompts: createFinanceRoutePrompts('经营利润表', '经营利润表'), component: null },
  { key: 'finance/reconciliation', label: '往来对账表', defaultHash: '#finance/reconciliation', matchPath: p => p === 'finance/reconciliation' || p.startsWith('finance/reconciliation/'), parseHash: parseReconciliationHash, formatHash: formatReconciliationHash, canAccess: s => canAccessRoute('finance/reconciliation', s), prompts: createFinanceRoutePrompts('往来对账表', '欠账单'), component: null },
  { key: 'finance/accounts', label: '资金余额与流水', defaultHash: '#finance/accounts', matchPath: p => p === 'finance/accounts' || p.startsWith('finance/accounts/'), parseHash: parseAccountsHash, formatHash: formatAccountsHash, canAccess: s => canAccessRoute('finance/accounts', s), prompts: createFinanceRoutePrompts('资金余额与流水', '资金流水'), component: null },
  { key: 'finance/payroll', label: '工资管理', defaultHash: '#finance/payroll', matchPath: p => p === 'finance/payroll' || p.startsWith('finance/payroll/'), parseHash: parsePayrollHash, formatHash: formatPayrollHash, canAccess: s => canAccessRoute('finance/payroll', s), prompts: createFinanceRoutePrompts('工资管理', '工资表'), component: null },
];

export interface StoresRouteState { readonly tab: StoreSettingsKind }
export interface PartiesRouteState { readonly tab: PartyKind }
export interface StaffRouteState { readonly role?: string }
export interface PaymentsRouteState { readonly tab: PaymentSettingsKind }
export interface FinanceCategoriesRouteState { readonly tab: FinanceCategoryKind }
export type SettingsRouteKey = 'settings/stores' | 'settings/parties' | 'settings/staff' | 'settings/payments' | 'settings/finance-categories';

export function createSettingsRoutePrompts(label: string): V2UnsavedPrompts {
  return {
    documentLabel: label, leaveTitle: `${label}还有未保存修改`, leaveBody: '刚才改的内容还没保存，直接离开会丢失，要继续吗？',
    passwordTitle: '修改密码前先确认', passwordBody: `当前${label}还有未保存的修改，将先放弃修改并打开修改密码窗口，要继续吗？`,
    logoutTitle: '退出登录前先确认', logoutBody: `当前${label}还有未保存的修改，退出后会丢失，要继续退出吗？`, forbiddenMessage: `当前账号无权查看${label}。`,
  };
}

export const parseStoresHash = (h: string): StoresRouteState => { const { path, params } = splitHash(h); return { tab: path === 'settings/warehouses' || params.get('tab') === 'warehouses' ? 'warehouses' : 'stores' }; };
export const formatStoresHash = (s: StoresRouteState) => s.tab === 'warehouses' ? '#settings/stores?tab=warehouses' : '#settings/stores';
export const parsePartiesHash = (h: string): PartiesRouteState => { const { path, params } = splitHash(h); return { tab: path === 'suppliers' || params.get('tab') === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER' }; };
export const formatPartiesHash = (s: PartiesRouteState) => s.tab === 'SUPPLIER' ? '#settings/parties?tab=SUPPLIER' : '#settings/parties';
export const parseStaffHash = (_h: string): StaffRouteState => ({});
export const formatStaffHash = (_s: StaffRouteState) => '#settings/staff';
export const parsePaymentsHash = (h: string): PaymentsRouteState => { const { path, params } = splitHash(h); return { tab: path === 'settings/fundAccounts' || params.get('tab') === 'accounts' ? 'accounts' : 'methods' }; };
export const formatPaymentsHash = (s: PaymentsRouteState) => s.tab === 'accounts' ? '#settings/payments?tab=accounts' : '#settings/payments';
export const parseFinanceCategoriesHash = (h: string): FinanceCategoriesRouteState => ({ tab: splitHash(h).params.get('tab') === 'INCOME' ? 'INCOME' : 'EXPENSE' });
export const formatFinanceCategoriesHash = (s: FinanceCategoriesRouteState) => s.tab === 'INCOME' ? '#settings/finance-categories?tab=INCOME' : '#settings/finance-categories';

const makeSettingsSpec = <T,>(key: SettingsRouteKey, label: string, matchPath: (p: string) => boolean, parseHash: (h: string) => T, formatHash: (s: T) => string) => ({
  key, label, defaultHash: `#${key}`, matchPath, parseHash, formatHash,
  canAccess: (s: Parameters<typeof canAccessRoute>[1]) => canAccessRoute(key, s),
  prompts: createSettingsRoutePrompts(label), component: null,
});

export const SETTINGS_V2_ROUTE_SPECS: readonly (Omit<V2RouteDefinition<any, null>, 'component'> & { readonly key: SettingsRouteKey; readonly component: null })[] = [
  makeSettingsSpec('settings/stores', '营业厅与仓库', p => p === 'settings/stores' || p === 'settings/warehouses', parseStoresHash, formatStoresHash),
  makeSettingsSpec('settings/parties', '往来单位', p => p === 'settings/parties' || p === 'customers' || p === 'suppliers', parsePartiesHash, formatPartiesHash),
  makeSettingsSpec('settings/staff', '员工与账号', p => p === 'settings/staff' || p === 'settings/accounts', parseStaffHash, formatStaffHash),
  makeSettingsSpec('settings/payments', '收款配置', p => p === 'settings/payments' || p === 'settings/fundAccounts', parsePaymentsHash, formatPaymentsHash),
  makeSettingsSpec('settings/finance-categories', '费用与收入项目', p => p === 'settings/finance-categories', parseFinanceCategoriesHash, formatFinanceCategoriesHash),
];
