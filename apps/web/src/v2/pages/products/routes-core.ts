import { BARCODE_SCHEMES, generateSkuBarcode } from '../../../../../../packages/application/src/barcode-generation.ts';
import { CATALOGUE_PRICE_KEYS, type CataloguePriceKey } from '../../../../../../packages/application/src/catalogue-price-input.ts';
import { hasAnyStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import { productCollarOptions, productShapeOptions, productThicknessOptions, productTrouserOptions } from '../../../products/attribute-options.ts';
import type { CategoryTreeIndex } from '../../../product-categories/tree-model.ts';
import type { ProductSettingTab } from '../../../product-settings/size-groups/contracts.ts';
import type { ProductionHostConfiguration } from '../../../production-host/configuration.ts';
import {
  PRODUCTS_V2_ROUTE_SPECS,
  createProductRoutePrompts,
  formatBarcodeSchemesHash,
  formatProductCategoriesHash,
  formatProductSettingsHash,
  formatProductsHash,
  parseBarcodeSchemesHash,
  parseProductCategoriesHash,
  parseProductSettingsHash,
  parseProductsHash,
  type BarcodeSchemesRouteState,
  type ProductCategoriesRouteState,
  type ProductSettingsRouteState,
  type ProductsRouteKey,
  type ProductsRouteState,
} from '../../app/route-specs.ts';
import { formatPlainTableAmount } from '../../ui/size-matrix-math.ts';

export {
  PRODUCTS_V2_ROUTE_SPECS,
  createProductRoutePrompts,
  formatBarcodeSchemesHash,
  formatProductCategoriesHash,
  formatProductSettingsHash,
  formatProductsHash,
  parseBarcodeSchemesHash,
  parseProductCategoriesHash,
  parseProductSettingsHash,
  parseProductsHash,
  type BarcodeSchemesRouteState,
  type ProductCategoriesRouteState,
  type ProductSettingsRouteState,
  type ProductsRouteKey,
  type ProductsRouteState,
};

export function extractDefaultSystemItemCode(productCode: string): string | null {
  return /(\d{7})$/.exec(productCode.trim())?.[1] ?? null;
}

export function isSuitCategoryPath(categoryAncestorNames: readonly string[]): boolean {
  return categoryAncestorNames.some(name => name === '西服' || name === '西裤');
}

export function validateCreateRequiredFields(
  values: {
    readonly productCode?: string | null;
    readonly name?: string | null;
    readonly categoryId?: string | null;
    readonly year?: number | null;
    readonly supplierId?: string | null;
    readonly seasonIds?: readonly string[] | null;
    readonly systemItemCode?: string | null;
  },
  isCreate: boolean,
  visibility = { supplier: true, year: true },
): string[] {
  if (!isCreate) return [];
  return [
    !values.productCode?.trim() && '款号',
    !values.name?.trim() && '商品名称',
    !values.categoryId && '商品分类',
    visibility.year && (values.year === null || values.year === undefined) && '年份',
    visibility.supplier && !values.supplierId && '供应商',
    (values.seasonIds ?? []).length === 0 && '季节',
    !values.systemItemCode?.trim() && '系统货号',
  ].filter(Boolean) as string[];
}

export function validateEditRequiredFields(values: Parameters<typeof validateCreateRequiredFields>[0], initialValues?: Parameters<typeof validateCreateRequiredFields>[0], visibility = { supplier: true, year: true }): string[] {
  const legacyEmpty = initialValues ? historicalEmptyFields(initialValues) : [];
  return validateCreateRequiredFields(values, true, visibility).filter(label => label !== '款号' && label !== '系统货号' && !legacyEmpty.includes(label));
}
export function historicalEmptyFields(values: Parameters<typeof validateCreateRequiredFields>[0]): string[] {
  return [!values.supplierId && '供应商', values.year == null && '年份', !values.seasonIds?.length && '季节'].filter(Boolean) as string[];
}
export interface BarcodeFilters { colors: string[]; fits: string[]; sizes: string[]; search: string }
export function matchesBarcodeFilters(row: { colorId: string; fitId: string; sizeId: string }, barcodes: readonly { barcode: string }[], filter: BarcodeFilters): boolean {
  return (!filter.colors.length || filter.colors.includes(row.colorId)) && (!filter.fits.length || filter.fits.includes(row.fitId))
    && (!filter.sizes.length || filter.sizes.includes(row.sizeId)) && (!filter.search.trim() || barcodes.some(b => b.barcode.toLowerCase().includes(filter.search.trim().toLowerCase())));
}

export function buildRetouchedDownloadList<T extends { readonly role?: string | null; readonly colorId?: string | null }>(
  images: readonly T[], styleCode: string, colors: readonly { readonly id: string; readonly label: string }[] | null,
): { img: T; filename: string }[] {
  const roleLabels: Record<string, string> = { MAIN: '主图', WHITE_BACKGROUND: '白底图', HANG_TAG: '吊牌图', DETAIL: '详情图' };
  const counts = new Map<string, number>();
  return images.map(img => {
    const label = img.role === 'COLOR'
      ? `颜色图_${colors?.find(c => c.id === img.colorId)?.label ?? img.colorId ?? '未分组'}`
      : roleLabels[img.role ?? ''] ?? '未分类';
    const idx = counts.get(label) ?? 0;
    counts.set(label, idx + 1);
    return { img, filename: `${styleCode || 'product'}_${label}_${idx + 1}.jpg` };
  });
}

export function resolveColorSwatchHex(colorName: string): string {
  const name = colorName.trim();
  const swatches: readonly [string, string][] = [
    ['花蓝','#4b74a6'],['黑湖蓝','#1e465c'],['上青','#243b5c'],['青花蓝','#34639c'],['云彩蓝','#6f9cc6'],['夜蓝','#1b2d4f'],['湖蓝','#2e7d9b'],
    ['雾霾蓝','#6c859c'],['灰蓝','#6c859c'],['藏青','#243b63'],['藏蓝','#243b63'],['深蓝','#234b78'],['牛仔蓝','#557b9b'],['宝蓝','#2455a4'],['天蓝','#79bce0'],
    ['纯灰','#8e939b'],['炭灰','#45484d'],['深灰','#52565e'],['浅灰','#c4c6c9'],['银灰','#b9bdc2'],['花灰','#999da3'],
    ['灰绿','#6e8273'],['青绿','#387d6b'],['墨绿','#254f3b'],['军绿','#59634a'],['豆绿','#7c9b76'],['浅绿','#9dbc8a'],
    ['花驼','#a88660'],['黄咖','#8f6438'],['深咖','#493329'],['燕麦米','#ddd4c2'],['燕麦','#ddd4c2'],['雅白','#f7f6f2'],['象牙白','#f1ead8'],['乳白','#f4f0e6'],['米白','#eee9dc'],
    ['靓红','#d6323b'],['大红','#c2262a'],['酒红','#722f3e'],['枣红','#7b2638'],['砖红','#a84e3c'],['暖黄','#e3b64b'],['姜黄','#c69b32'],
    ['纯黑','#171717'],['深黑','#171717'],['卡其','#b7a47a'],['焦糖','#a86436'],['条纹','#8c9baa'],['格纹','#7e8f84'],
    ['蓝','#3975b8'],['灰','#85888c'],['黑','#222222'],['白','#ffffff'],['驼','#b58b62'],['咖','#76513b'],['棕','#79533c'],
    ['红','#d33a36'],['粉','#e9a5b4'],['紫','#79549a'],['绿','#4c8b58'],['黄','#e5c447'],['橙','#e8873b'],['花','#bb8caa'],['米','#d9c8a5'],['杏','#e8c6a4'],
  ];
  const match = [...swatches].sort((a, b) => b[0].length - a[0].length).find(([keyword]) => name.includes(keyword));
  if (match) return match[1];
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 38% 55%)`;
}

export function previewSkuBarcode(input: {
  schemeId: string | null; systemItemCode: string | null; colorCode: string | null;
  fitCode: string | null; sizeCode: string | null;
}): string | null {
  if (!input.schemeId || !input.systemItemCode || !input.colorCode || !input.sizeCode) return null;
  if (input.sizeCode === '900' && input.schemeId !== BARCODE_SCHEMES.y2026) return null;
  try {
    return generateSkuBarcode({ schemeId: input.schemeId, productSegment: input.systemItemCode, colorCode: input.colorCode, fitCode: input.fitCode, sizeCode: input.sizeCode });
  } catch { return null; }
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
