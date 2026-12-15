import { BARCODE_SCHEMES } from '../../../../../../packages/application/src/barcode-generation.ts';
import { CATALOGUE_PRICE_KEYS, type CataloguePriceKey } from '../../../../../../packages/application/src/catalogue-price-input.ts';
import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import { productCollarOptions, productShapeOptions, productThicknessOptions, productTrouserOptions } from '../../../app/runtime/products/attribute-options.ts';
import type { CategoryTreeIndex } from '../../../product-categories/tree-model.ts';
import type { ProductSettingTab } from '../../../product-settings/size-groups/contracts.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import { canAccessRoute, type V2RouteDefinition, type V2UnsavedPrompts } from '../../app/route-registry-core.ts';
import { formatPlainTableAmount } from '../../ui/size-matrix-math.ts';

export type ProductsRouteKey = 'products' | 'product-categories' | 'product-settings' | 'barcode-schemes';

export type ProductsRouteState =
  | { readonly mode: 'list' }
  | { readonly mode: 'create' }
  | { readonly mode: 'view'; readonly id: string }
  | { readonly mode: 'edit'; readonly id: string };

export interface ProductCategoriesRouteState {
  readonly selectedId?: string;
}

export interface ProductSettingsRouteState {
  readonly tab: ProductSettingTab;
}

export interface BarcodeSchemesRouteState {
  readonly schemeId?: string;
}

export const PRODUCT_SETTING_TABS: readonly { readonly key: ProductSettingTab; readonly label: string }[] = [
  { key: 'colors', label: '颜色' },
  { key: 'groups', label: '尺码组' },
  { key: 'fits', label: '版型' },
  { key: 'seasons', label: '季节' },
] as const;

export const PRODUCT_PRICE_FIELDS: readonly {
  readonly key: CataloguePriceKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly primary?: true;
}[] = [
  { key: 'purchase_price', label: '采购价', shortLabel: '采购价', primary: true },
  { key: 'retail_price', label: '零售价', shortLabel: '零售价', primary: true },
  { key: 'wholesale5_price', label: '五级批发价（工厂店供货价）', shortLabel: '五级（工厂店供货）' },
  { key: 'wholesale6_price', label: '六级批发价（贴牌价）', shortLabel: '六级（贴牌价）' },
  { key: 'wholesale7_price', label: '七级批发价（批发价）', shortLabel: '七级（批发价）' },
  { key: 'wholesale8_price', label: '八级批发价（代理商供货价）', shortLabel: '八级（代理商供货）' },
  { key: 'wholesale9_price', label: '九级批发价（工厂店零售价）', shortLabel: '九级（工厂店零售）' },
  { key: 'wholesale10_price', label: '十级批发价（葛玉珠）', shortLabel: '十级（葛玉珠）' },
  { key: 'minimum_price', label: '最低售价', shortLabel: '最低售价', primary: true },
] as const;

export const PRODUCT_BASE_FIELD_ORDER = [
  'productCode',
  'name',
  'categoryId',
  'year',
  'seasonIds',
  'supplierId',
  'thickness',
  'collarPantsType',
  'systemItemCode',
  'enabled',
] as const;

export const PRODUCT_THICKNESS_OPTIONS = productThicknessOptions;
export const PRODUCT_COLLAR_OPTIONS = productCollarOptions;
export const PRODUCT_TROUSER_OPTIONS = productTrouserOptions;
export const PRODUCT_SHAPE_OPTIONS = productShapeOptions;

const COLLAR_ROOTS = new Set(['T恤', '衬衫', '卫衣', '毛衫', '夹克', '风衣', '派克', '大衣', '西服', '保暖服装', '皮革服装', '毛皮服装']);
const TROUSER_ROOTS = new Set(['长裤', '短裤', '中裤']);
const SUIT_SCHEME_CATEGORIES = new Set(['西服', '西裤']);
const COLLAR_CODES = new Set<string>(productCollarOptions.map(([code]) => code));
const TROUSER_CODES = new Set<string>(productTrouserOptions.map(([code]) => code));
export const SHAPE_LABEL_MAP = new Map<string, string>([...productCollarOptions, ...productTrouserOptions]);

export function shapeOptionsForCategoryPath(path: readonly string[]): readonly (readonly [string, string])[] {
  const root = path[0];
  const leaf = path.at(-1);
  if (!root) return productShapeOptions;
  if (TROUSER_ROOTS.has(root) || (root === '西服' && leaf === '西裤')) return productTrouserOptions;
  if (COLLAR_ROOTS.has(root) || (root === '内着' && leaf === '内衣')) return productCollarOptions;
  return [];
}

export function allowedShapeCodesForCategories(
  categories: readonly { readonly id: string; readonly label: string }[] | null | undefined,
  meta: ReadonlyMap<string, { readonly label: string; readonly parentLabel?: string }> | undefined,
): ReadonlySet<string> | null {
  if (!categories || categories.length === 0) return null;
  let allowCollar = false;
  let allowTrouser = false;
  for (const cat of categories) {
    const info = meta?.get(cat.id);
    const leaf = info?.label ?? cat.label;
    const root = info?.parentLabel ?? leaf;
    if (TROUSER_ROOTS.has(root) || (root === '西服' && leaf === '西裤')) allowTrouser = true;
    else if (COLLAR_ROOTS.has(root) || (root === '内着' && leaf === '内衣')) allowCollar = true;
  }
  const allowed = new Set<string>();
  if (allowCollar) for (const c of COLLAR_CODES) allowed.add(c);
  if (allowTrouser) for (const c of TROUSER_CODES) allowed.add(c);
  return allowed;
}

export function isKnownShapeCode(code: string): boolean {
  return COLLAR_CODES.has(code) || TROUSER_CODES.has(code);
}

/**
 * Online default barcode scheme rule for newly created products:
 * Suit & suit trousers (西服 / 西裤) and all their descendant categories default to 2026;
 * all other categories default to 2023. Manual selection always overrides.
 */
export function resolveDefaultBarcodeSchemeId(categoryAncestorNames: readonly string[]): string {
  return categoryAncestorNames.some(name => SUIT_SCHEME_CATEGORIES.has(name))
    ? BARCODE_SCHEMES.y2026
    : BARCODE_SCHEMES.y2023;
}

export function collectCategorySubtreeIds(index: CategoryTreeIndex, rootId: string): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    const children = index.children.get(id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]!.id);
    }
  }
  return result;
}

export function computeCategorySubtreeCounts(index: CategoryTreeIndex): ReadonlyMap<string, number | null> {
  const memo = new Map<string, number | null>();
  const visit = (id: string, path: Set<string>): number | null => {
    if (memo.has(id)) return memo.get(id)!;
    if (path.has(id)) return null;
    path.add(id);
    const node = index.byId.get(id);
    let hasNumber = node?.productCount !== null && node?.productCount !== undefined;
    let total = node?.productCount ?? 0;
    for (const child of index.children.get(id) ?? []) {
      const sub = visit(child.id, path);
      if (sub !== null) {
        hasNumber = true;
        total += sub;
      }
    }
    path.delete(id);
    const value = hasNumber ? total : null;
    memo.set(id, value);
    return value;
  };
  for (const id of index.byId.keys()) visit(id, new Set());
  return memo;
}

export function cleanPriceToken(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/^[¥￥]\s*(?=\S)/, '');
  return /^(?:[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(stripped) ? stripped.replace(/,/g, '') : stripped;
}

export function isValidPriceString(text: string): boolean {
  return text === '' || /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(text);
}

export const formatProductPrice = (raw: string | number | null | undefined): string => formatPlainTableAmount(raw);

export function parsePastedPrices(
  raw: string,
  startKey: CataloguePriceKey,
  current: Readonly<Record<CataloguePriceKey, string | null>>,
):
  | { readonly ok: true; readonly next: Record<CataloguePriceKey, string | null>; readonly multiCell: boolean }
  | { readonly ok: false; readonly message: string } {
  const startIndex = CATALOGUE_PRICE_KEYS.indexOf(startKey);
  if (startIndex < 0) return { ok: false, message: '价格栏位无效。' };
  if (!/[\t\r\n]/.test(raw)) {
    const cleaned = cleanPriceToken(raw);
    if (!isValidPriceString(cleaned)) {
      return { ok: false, message: '价格必须是非负金额，最多两位小数；空白表示未设置。' };
    }
    return {
      ok: true,
      multiCell: false,
      next: { ...current, [startKey]: cleaned === '' ? null : cleaned },
    };
  }
  const cells = raw.replace(/\r\n?/g, '\n').replace(/\n$/, '').split(/[\t\n]/).map(cleanPriceToken);
  const targetKeys = CATALOGUE_PRICE_KEYS.slice(startIndex);
  if (cells.length > targetKeys.length) {
    return { ok: false, message: `价格最多可粘贴 ${targetKeys.length} 项` };
  }
  if (cells.some(token => !isValidPriceString(token))) {
    return { ok: false, message: '价格必须是非负金额，最多两位小数；空白表示未设置。' };
  }
  const next = { ...current };
  cells.forEach((token, idx) => {
    next[targetKeys[idx]!] = token === '' ? null : token;
  });
  return { ok: true, multiCell: true, next };
}

export function canMaintainProducts(
  principal: RoleSubject | undefined,
  configuration: Pick<ProductionHostConfiguration, 'routes'>,
): boolean {
  return Boolean(
    configuration.routes.maintenance?.products === true
    && principal
    && hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'),
  );
}

export function canMaintainProductMedia(
  principal: RoleSubject | undefined,
  configuration: Pick<ProductionHostConfiguration, 'routes'>,
): boolean {
  return Boolean(
    configuration.routes.productMediaReady === true
    && canMaintainProducts(principal, configuration),
  );
}

export function canMaintainCatalogue(
  principal: RoleSubject | undefined,
  configuration: Pick<ProductionHostConfiguration, 'routes'>,
  kind: 'CATEGORY' | 'COLOR' | 'FIT',
): boolean {
  const flags = configuration.routes.maintenance;
  const flag = kind === 'CATEGORY' ? flags?.categories : kind === 'COLOR' ? flags?.colors : flags?.fits;
  return Boolean(flag === true && principal && hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'));
}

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

function splitHash(raw: string): { path: string; params: URLSearchParams } {
  const clean = raw.replace(/^#/, '');
  const qIndex = clean.indexOf('?');
  const path = (qIndex >= 0 ? clean.slice(0, qIndex) : clean).replace(/^\/+/, '');
  const params = new URLSearchParams(qIndex >= 0 ? clean.slice(qIndex + 1) : '');
  return { path, params };
}

export function parseProductsHash(rawHash: string): ProductsRouteState {
  const { path } = splitHash(rawHash);
  if (path === 'products/new') return { mode: 'create' };
  if (path.startsWith('products/view/')) {
    try {
      const id = decodeURIComponent(path.slice('products/view/'.length)).trim();
      if (id) return { mode: 'view', id };
    } catch {
      return { mode: 'list' };
    }
  }
  if (path.startsWith('products/edit/')) {
    try {
      const id = decodeURIComponent(path.slice('products/edit/'.length)).trim();
      if (id) return { mode: 'edit', id };
    } catch {
      return { mode: 'list' };
    }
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
  const { params } = splitHash(rawHash);
  const selectedId = (params.get('id') ?? '').trim();
  return selectedId ? { selectedId } : {};
}

export function formatProductCategoriesHash(state: ProductCategoriesRouteState): string {
  return state.selectedId ? `#product-categories?id=${encodeURIComponent(state.selectedId)}` : '#product-categories';
}

export function parseProductSettingsHash(rawHash: string): ProductSettingsRouteState {
  const { params } = splitHash(rawHash);
  const raw = params.get('tab');
  const tab: ProductSettingTab = raw === 'groups' || raw === 'fits' || raw === 'seasons' ? raw : 'colors';
  return { tab };
}

export function formatProductSettingsHash(state: ProductSettingsRouteState): string {
  return state.tab === 'colors' ? '#product-settings' : `#product-settings?tab=${state.tab}`;
}

export function parseBarcodeSchemesHash(rawHash: string): BarcodeSchemesRouteState {
  const { params } = splitHash(rawHash);
  const schemeId = (params.get('id') ?? '').trim();
  return schemeId ? { schemeId } : {};
}

export function formatBarcodeSchemesHash(state: BarcodeSchemesRouteState): string {
  return state.schemeId ? `#barcode-schemes?id=${encodeURIComponent(state.schemeId)}` : '#barcode-schemes';
}

function makeSpec<T>(
  key: ProductsRouteKey,
  label: string,
  matchPath: (p: string) => boolean,
  parseHash: (h: string) => T,
  formatHash: (s: T) => string,
): Omit<V2RouteDefinition<T, null>, 'component'> & { readonly key: ProductsRouteKey; readonly component: null } {
  return {
    key,
    label,
    defaultHash: `#${key}`,
    matchPath,
    parseHash,
    formatHash,
    canAccess: subject => canAccessRoute(key, subject),
    prompts: createProductRoutePrompts(label),
    component: null,
  };
}

export const PRODUCTS_V2_ROUTE_SPECS = [
  makeSpec('products', '商品信息', p => p === 'products' || p.startsWith('products/'), parseProductsHash, formatProductsHash),
  makeSpec('product-categories', '商品分类', p => p === 'product-categories', parseProductCategoriesHash, formatProductCategoriesHash),
  makeSpec('product-settings', '商品设置', p => p === 'product-settings', parseProductSettingsHash, formatProductSettingsHash),
  makeSpec('barcode-schemes', '条码方案', p => p === 'barcode-schemes', parseBarcodeSchemesHash, formatBarcodeSchemesHash),
] as const;
