import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BARCODE_SCHEMES } from '../../../packages/application/src/barcode-generation.ts';
import { CATALOGUE_PRICE_KEYS } from '../../../packages/application/src/catalogue-price-input.ts';
import { categoryTreeIndex } from '../src/product-categories/tree-model.ts';
import { resolveV2Hash } from '../src/v2/app/route-registry-core.ts';
import {
  extractDefaultSystemItemCode,
  isSuitCategoryPath,
  resolveColorSwatchHex,
  validateCreateRequiredFields,
  validateEditRequiredFields,
  historicalEmptyFields,
  matchesBarcodeFilters,
  buildRetouchedDownloadList,
  previewSkuBarcode,
  PRODUCTS_V2_ROUTE_SPECS,
  PRODUCT_BASE_FIELD_ORDER,
  PRODUCT_PRICE_FIELDS,
  allowedShapeCodesForCategories,
  canMaintainCatalogue,
  canMaintainProductMedia,
  canMaintainProducts,
  collectCategorySubtreeIds,
  computeCategorySubtreeCounts,
  formatBarcodeSchemesHash,
  formatProductCategoriesHash,
  formatProductPrice,
  formatProductSettingsHash,
  formatProductsHash,
  parseBarcodeSchemesHash,
  parsePastedPrices,
  parseProductCategoriesHash,
  parseProductSettingsHash,
  parseProductsHash,
  resolveDefaultBarcodeSchemeId,
  shapeOptionsForCategoryPath,
} from '../src/v2/pages/products/routes-core.ts';

test('product create helpers normalize defaults and barcode previews', () => {
  assert.equal(extractDefaultSystemItemCode(' ABC-1234567 '), '1234567');
  assert.equal(extractDefaultSystemItemCode('123456'), null);
  assert.equal(extractDefaultSystemItemCode('ABC123456X'), null);
  assert.equal(isSuitCategoryPath(['男装', '西服', '单西']), true);
  assert.equal(isSuitCategoryPath(['衬衫']), false);
  assert.equal(resolveColorSwatchHex('藏青'), '#243b63');
  assert.match(resolveColorSwatchHex('特别色'), /^hsl\(/);
  assert.deepEqual(
    validateCreateRequiredFields(
      {
        productCode: '968KZ5399265',
        name: '修身西裤',
        categoryId: 'cat-1',
        year: 2026,
        supplierId: 'sup-1',
        seasonIds: [],
        systemItemCode: '5399265',
      },
      true,
    ),
    ['季节'],
  );
  assert.deepEqual(
    validateCreateRequiredFields(
      {
        productCode: '',
        name: '',
        categoryId: '',
        year: null,
        supplierId: null,
        seasonIds: [],
        systemItemCode: null,
      },
      true,
    ),
    ['款号', '商品名称', '商品分类', '年份', '供应商', '季节', '系统货号'],
  );
  assert.deepEqual(validateCreateRequiredFields({ seasonIds: [] }, false), []);
  const base = { systemItemCode: '1234567', colorCode: '01', fitCode: '2', sizeCode: '165' };
  assert.equal(previewSkuBarcode({ ...base, schemeId: BARCODE_SCHEMES.y2023 }), '9123456701165');
  assert.equal(previewSkuBarcode({ ...base, schemeId: BARCODE_SCHEMES.y2026 }), '52123456701165');
  assert.equal(previewSkuBarcode({ ...base, sizeCode: '900', schemeId: BARCODE_SCHEMES.y2023 }), null);
});

test('unified redesign guard: no custom grey inputs, no summary strip, 4-tab drawer, UiMoneyInput & UiSwitch adopted', () => {
  const prodDir = path.join(process.cwd(), 'apps/web/src/v2/pages/products');
  const cssSrc = fs.readFileSync(path.join(prodDir, 'products.css'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(prodDir, 'ProductWorkbenchDrawerV2.tsx'), 'utf8');
  const panelsSrc = fs.readFileSync(path.join(prodDir, 'CataloguePanelsV2.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.join(prodDir, 'ProductCategorySidebarV2.tsx'), 'utf8');
  const barcodeSrc = fs.readFileSync(path.join(prodDir, 'ProductBarcodesStockV2.tsx'), 'utf8');
  const mediaSrc = fs.readFileSync(path.join(prodDir, 'ProductMediaPanelsV2.tsx'), 'utf8');

  assert.ok(!cssSrc.includes('.nj-prod-input'), 'custom grey .nj-prod-input must stay deleted');
  assert.ok(cssSrc.includes('.nj-prod-form-surface .nj-filter-control > .arco-input'), 'bare allowClear={false} UiFilterInput must get white-bg 1px border in modals and drawer');
  assert.ok(!drawerSrc.includes('nj-prod-summary-strip'), 'redundant summary strip must stay deleted');
  assert.ok(drawerSrc.includes('UiMoneyInput') && drawerSrc.includes('UiSwitch') && drawerSrc.includes('UiSegmented'), 'drawer must reuse public V2 controls');
  assert.ok(panelsSrc.includes('UiSwitch') && !panelsSrc.includes('UiCheckbox'), 'dictionary modal must use UiSwitch');
  assert.ok(!sidebarSrc.includes('nj-prod-tree-icon-btn'), 'category sidebar must use UiButton');
  assert.ok(barcodeSrc.includes("header: '历史兼容条码'"), 'barcode table exposes retained codes');
  assert.ok(mediaSrc.includes('nj-prod-mobile-card'), 'mobile real photos must use compact per-color cards');
});

 test('PRODUCTS_V2_ROUTE_SPECS resolves products, categories, settings, and barcode-schemes without hijacking label-printing', () => {
  assert.deepEqual(parseProductsHash('#products'), { mode: 'list' });
  assert.deepEqual(parseProductsHash('#products/new'), { mode: 'create' });
  assert.deepEqual(parseProductsHash('#products/edit/prod-1'), { mode: 'edit', id: 'prod-1' });
  assert.deepEqual(parseProductsHash('#products/view/prod%202'), { mode: 'view', id: 'prod 2' });
  assert.deepEqual(parseProductsHash('#products/view/%E0%A4%A'), { mode: 'list' });
  assert.equal(formatProductsHash({ mode: 'create' }), '#products/new');
  assert.equal(formatProductsHash({ mode: 'edit', id: 'p-1' }), '#products/edit/p-1');

  assert.deepEqual(parseProductCategoriesHash('#product-categories?id=cat-1'), { selectedId: 'cat-1' });
  assert.equal(formatProductCategoriesHash({ selectedId: 'cat-1' }), '#product-categories?id=cat-1');

  assert.deepEqual(parseProductSettingsHash('#product-settings'), { tab: 'colors' });
  assert.deepEqual(parseProductSettingsHash('#product-settings?tab=groups'), { tab: 'groups' });
  assert.deepEqual(parseProductSettingsHash('#product-settings?tab=fits'), { tab: 'fits' });
  assert.deepEqual(parseProductSettingsHash('#product-settings?tab=seasons'), { tab: 'seasons' });
  assert.equal(formatProductSettingsHash({ tab: 'fits' }), '#product-settings?tab=fits');

  assert.deepEqual(parseBarcodeSchemesHash('#barcode-schemes?id=s1'), { schemeId: 's1' });
  assert.equal(formatBarcodeSchemesHash({ schemeId: 's1' }), '#barcode-schemes?id=s1');

  const r1 = resolveV2Hash('#products/new', PRODUCTS_V2_ROUTE_SPECS);
  assert.equal(r1.kind, 'v2');
  assert.equal(r1.entry.key, 'products');

  const r2 = resolveV2Hash('#product-settings?tab=seasons', PRODUCTS_V2_ROUTE_SPECS);
  assert.equal(r2.kind, 'v2');
  assert.equal(r2.entry.key, 'product-settings');

  // label-printing must stay untouched and fall back to legacy
  const labelRes = resolveV2Hash('#label-printing', PRODUCTS_V2_ROUTE_SPECS);
  assert.equal(labelRes.kind, 'legacy');
  assert.equal(labelRes.legacyUrl, '/#label-printing');
});

test('role permissions enforce strict ADMIN/WAREHOUSE write, SALESPERSON & FINANCE denied on product routes', () => {
  const routes = {
    maintenance: { products: true, categories: true, colors: true, fits: true, categoryOrderReady: true },
    productMediaReady: true,
  } as Parameters<typeof canMaintainProducts>[1]['routes'];
  const config = { routes };

  const admin = { role: 'ADMIN', roles: ['ADMIN'] };
  const warehouse = { role: 'WAREHOUSE', roles: ['WAREHOUSE'] };
  const salesperson = { role: 'SALESPERSON', roles: ['SALESPERSON'] };
  const finance = { role: 'FINANCE', roles: ['FINANCE'] };

  assert.equal(canMaintainProducts(admin, config), true);
  assert.equal(canMaintainProducts(warehouse, config), true);
  assert.equal(canMaintainProducts(salesperson, config), false);
  assert.equal(canMaintainProducts(finance, config), false);

  assert.equal(canMaintainProductMedia(admin, config), true);
  assert.equal(canMaintainProductMedia(salesperson, config), false);
  assert.equal(canMaintainCatalogue(warehouse, config, 'CATEGORY'), true);
  assert.equal(canMaintainCatalogue(salesperson, config, 'COLOR'), false);

  for (const spec of PRODUCTS_V2_ROUTE_SPECS) {
    assert.equal(spec.canAccess(admin), true, `ADMIN can access ${spec.key}`);
    assert.equal(spec.canAccess(warehouse), true, `WAREHOUSE can access ${spec.key}`);
    assert.equal(spec.canAccess(salesperson), false, `SALESPERSON cannot access ${spec.key}`);
    assert.equal(spec.canAccess(finance), false, `FINANCE cannot access ${spec.key}`);
  }
});

test('field order, 9-tier price order, and Excel multi-cell paste preserve online contract', () => {
  assert.deepEqual(PRODUCT_BASE_FIELD_ORDER, [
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
  ]);
  assert.deepEqual(
    PRODUCT_PRICE_FIELDS.map(f => f.key),
    [...CATALOGUE_PRICE_KEYS],
  );

  const blank = Object.fromEntries(CATALOGUE_PRICE_KEYS.map(k => [k, null])) as Record<(typeof CATALOGUE_PRICE_KEYS)[number], string | null>;
  const pasted = parsePastedPrices('¥ 760\n2,680.50\n1340\n1180\n1480\n1290\n1880\n1120\n2180\n', 'purchase_price', blank);
  assert.equal(pasted.ok, true);
  if (pasted.ok) {
    assert.equal(pasted.multiCell, true);
    assert.equal(pasted.next.purchase_price, '760');
    assert.equal(pasted.next.retail_price, '2680.50');
    assert.equal(pasted.next.wholesale10_price, '1120');
    assert.equal(pasted.next.minimum_price, '2180');
  }

  const invalid = parsePastedPrices('-10', 'retail_price', blank);
  assert.equal(invalid.ok, false);
});

test('default barcode scheme rule and collar/trouser category linkage match online rules', () => {
  assert.equal(resolveDefaultBarcodeSchemeId(['西服']), BARCODE_SCHEMES.y2026);
  assert.equal(resolveDefaultBarcodeSchemeId(['西服', '单西']), BARCODE_SCHEMES.y2026);
  assert.equal(resolveDefaultBarcodeSchemeId(['长裤', '西裤']), BARCODE_SCHEMES.y2026);
  assert.equal(resolveDefaultBarcodeSchemeId(['衬衫', '正装衬衫']), BARCODE_SCHEMES.y2023);
  assert.equal(resolveDefaultBarcodeSchemeId(['毛衫']), BARCODE_SCHEMES.y2023);

  const blazerShapes = shapeOptionsForCategoryPath(['西服', '单西']).map(([c]) => c);
  assert.ok(blazerShapes.includes('平驳头'));
  assert.ok(!blazerShapes.includes('直筒'));

  const suitTrouserShapes = shapeOptionsForCategoryPath(['西服', '西裤']).map(([c]) => c);
  assert.ok(suitTrouserShapes.includes('直筒'));
  assert.ok(!suitTrouserShapes.includes('圆领'));

  const allowed = allowedShapeCodesForCategories(
    [{ id: 'c2', label: '西裤' }],
    new Map([['c2', { label: '西裤', parentLabel: '西服' }]]),
  );
  assert.ok(allowed?.has('直筒'));
  assert.ok(!allowed?.has('圆领'));
});

test('collectCategorySubtreeIds and computeCategorySubtreeCounts aggregate multi-level trees safely', () => {
  const index = categoryTreeIndex([
    { id: 'r1', code: null, name: '西服', parentId: null, displayOrder: 0, version: 1, productCount: 10, childCount: 1 },
    { id: 'c1', code: null, name: '单西', parentId: 'r1', displayOrder: 0, version: 1, productCount: 6, childCount: 1 },
    { id: 'g1', code: null, name: '桑蚕丝单西', parentId: 'c1', displayOrder: 0, version: 1, productCount: 2, childCount: 0 },
    { id: 'r2', code: null, name: '衬衫', parentId: null, displayOrder: 1, version: 1, productCount: 0, childCount: 1 },
    { id: 'c2', code: null, name: '长袖衬衫', parentId: 'r2', displayOrder: 0, version: 1, productCount: 45, childCount: 0 },
    { id: 'r3', code: null, name: '未统计类', parentId: null, displayOrder: 2, version: 1, productCount: null, childCount: 0 },
  ]);
  assert.deepEqual(collectCategorySubtreeIds(index, 'r1'), ['r1', 'c1', 'g1']);
  assert.deepEqual(collectCategorySubtreeIds(index, 'r2'), ['r2', 'c2']);
  const counts = computeCategorySubtreeCounts(index);
  assert.equal(counts.get('r1'), 18);
  assert.equal(counts.get('c1'), 8);
  assert.equal(counts.get('g1'), 2);
  assert.equal(counts.get('r2'), 45);
  assert.equal(counts.get('r3'), null);
});

test('sidebar is slimmed to products + label-printing while registry keeps all 4 product routes', () => {
  const navConfigSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/navigation-config.tsx'), 'utf8');
  const registrySrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.ok(registrySrc.includes('PRODUCTS_V2_ROUTES'), 'registry.ts must register PRODUCTS_V2_ROUTES');
  assert.ok(!navConfigSrc.includes("{ key: 'product-categories', label: '商品分类' }"), 'sidebar should be slimmed per option 1B');
  assert.ok(navConfigSrc.includes("{ key: 'label-printing', label: '标签打印' }"), 'label-printing entry must stay intact');
});

test('DictionaryManagerPanelV2 isolates LatestQuery disposal from pageSize changes', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/products/CataloguePanelsV2.tsx'), 'utf8');
  assert.ok(
    src.includes('useEffect(() => () => query.dispose(), [query]);'),
    'LatestQuery disposal must depend only on [query] so changing pageSize never kills the active query instance',
  );
  assert.doesNotMatch(
    src,
    /query\.dispose\(\);[\s\S]{0,60}pageSize/,
    'pageSize must never appear in an effect dependency list that disposes query',
  );
});

test('ProductWorkbenchDrawerV2 binds entityId scope, guards read-only create, and does not reset baseline on writeState.phase', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx'), 'utf8');
  assert.ok(
    src.includes('p.reads.createScope(`v2-products-drawer:${p.principal.accountId}:${p.mode}`, targetEntityId)'),
    'drawer must create an entityId-bound ReadScope so originalCommand recovery matches scope.entityId',
  );
  assert.ok(
    src.includes('if (!useEditor) {\n    if (!p.productId) return null;'),
    'read-only roles opening create mode must never fall through to EditableProductWorkbench',
  );
  assert.doesNotMatch(
    src,
    /applyBaseline\(p\.initialBaseline\)[\s\S]{0,900}writeState\.phase\]/,
    'initialBaseline hydration effect must not depend on writeState.phase',
  );
});

test('Products prelaunch audit sweep: price formatting, container query, sticky actions, alignment, hover zoom, AbortController, and LatestQuery lifecycle', () => {
  assert.equal(formatProductPrice(1259), '1,259.00');
  assert.equal(formatProductPrice('1259.5'), '1,259.50');
  assert.equal(formatProductPrice('-1000'), '-1,000.00');
  assert.equal(formatProductPrice(null), '—');

  const prodDir = path.join(process.cwd(), 'apps/web/src/v2/pages/products');
  const cssSrc = fs.readFileSync(path.join(prodDir, 'products.css'), 'utf8');
  const listSrc = fs.readFileSync(path.join(prodDir, 'ProductsPageV2.tsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(prodDir, 'ProductWorkbenchDrawerV2.tsx'), 'utf8');
  const mediaSrc = fs.readFileSync(path.join(prodDir, 'ProductMediaPanelsV2.tsx'), 'utf8');
  const catSrc = fs.readFileSync(path.join(prodDir, 'CataloguePagesV2.tsx'), 'utf8');
  const panelsSrc = fs.readFileSync(path.join(prodDir, 'CataloguePanelsV2.tsx'), 'utf8');
  const barcodeSrc = fs.readFileSync(path.join(prodDir, 'ProductBarcodesStockV2.tsx'), 'utf8');

  assert.match(cssSrc, /\.nj-prod-main\s*\{[^}]*container-type:\s*inline-size/, 'products.css must attach container-type: inline-size to .nj-prod-main');
  assert.match(cssSrc, /\.nj-prod-label\s*\{[^}]*height:\s*22px/, 'products.css must fix .nj-prod-label height to 22px so style code and product name inputs align');
  assert.ok(listSrc.includes('nj-sticky-action-th') && listSrc.includes('nj-sticky-action-td'), 'ProductsPageV2 must use V2 sticky action column');
  assert.ok(listSrc.includes('formatProductPrice(row.retailPrice)'), 'ProductsPageV2 retail price cell must omit ¥ and format with 2 decimals');
  assert.ok(listSrc.includes('if (wasEdit && success) {') && listSrc.includes('runListQuery({ ...success.parameters })'), 'Editing a product must preserve current page instead of jumping back to page 1');
  assert.ok(listSrc.includes('drawerBusyBlockRef') && listSrc.includes('blockedReason:'), 'ProductsPageV2 leave guard must distinguish saving/uploading state and clean up on unmount');
  assert.ok(drawerSrc.includes('删除商品') && drawerSrc.includes("action: 'DELETE'"), 'v4 restores explicit confirmed deletion');
  assert.ok(drawerSrc.includes('formatProductPrice(val)'), 'Read-only wholesale price table cells must omit ¥');
  assert.ok(mediaSrc.includes('nj-photo-zoom-wrap') && mediaSrc.includes('new AbortController()') && mediaSrc.includes('onAccessFailure'), 'RetouchedPhotosPanelV2 must provide 260x260 hover preview and MobileColorPhotosPanelV2 must use AbortController + onAccessFailure');

  // Every new LatestQuery across products/ must be constructed inside useMemo (never ephemeral local instances)
  for (const [name, src] of [
    ['ProductsPageV2.tsx', listSrc],
    ['CataloguePagesV2.tsx', catSrc],
    ['CataloguePanelsV2.tsx', panelsSrc],
    ['ProductBarcodesStockV2.tsx', barcodeSrc],
    ['ProductMediaPanelsV2.tsx', mediaSrc],
    ['ProductWorkbenchDrawerV2.tsx', drawerSrc],
  ] as const) {
    const matches = [...src.matchAll(/new LatestQuery/g)];
    assert.ok(matches.length > 0, `${name} should use LatestQuery`);
    for (const m of matches) {
      const prefix = src.slice(Math.max(0, (m.index ?? 0) - 80), m.index ?? 0);
      assert.ok(prefix.includes('useMemo('), `${name} must construct LatestQuery inside useMemo, not as a local ephemeral instance`);
    }
  }
});


test('edit requires shared basics but permits historical empty system item code', () => {
  const valid = { name: '西裤', categoryId: 'cat', supplierId: 'sup', year: 2026, seasonIds: ['spring'], systemItemCode: null };
  assert.deepEqual(validateEditRequiredFields(valid), []);
  assert.deepEqual(validateEditRequiredFields({}), ['商品名称', '商品分类', '年份', '供应商', '季节']);
  for (const [key, value, label] of [
    ['name', '  ', '商品名称'], ['categoryId', '', '商品分类'], ['supplierId', null, '供应商'],
    ['year', null, '年份'], ['seasonIds', [], '季节'],
  ] as const) {
    assert.deepEqual(validateEditRequiredFields({ ...valid, [key]: value }), [label]);
  }
});

test('v4 four title-only tabs, ordered specs, inline field feedback and baseline-compatible validation', () => {
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx', 'utf8');
  const tabs = src.split('\n').filter(line => line.includes('<Tabs.TabPane'));
  assert.equal(tabs.length, 8);
  for (const title of ['基础资料', '规格与条码', '商品价格', '商品图片']) assert.equal(tabs.filter(line => line.includes(`title="${title}"`)).length, 2);
  assert.ok(tabs.every(line => !/nj-prod-tab-meta|缺|\{/.test(line)));
  const spec = src.slice(src.indexOf("{activeTab === 'specs' ? ("), src.indexOf('<ProductEditorBarcodesPanelV2 canSupplement'));
  assert.ok(spec.indexOf('ariaLabel="颜色"') < spec.indexOf('ariaLabel="尺码组"'));
  assert.ok(spec.indexOf('ariaLabel="尺码组"') < spec.indexOf('ariaLabel="版型"'));
  assert.doesNotMatch(src, /maxTagCount|nj-prod-color-bar|nj-prod-color-chip/);
  assert.match(src, /validateEditRequiredFields\(values, initialValues, visibility\)/);
  assert.ok(src.includes('label="老款兼容"') && src.includes('老款原空允许暂存'));
  assert.ok(src.includes('nj-field-err-wrap') && src.includes('nj-err-bubble nj-err-bubble--bottom nj-err-bubble--left'));
  assert.ok(src.includes("setActiveTab(missingBase.length ? 'main' : 'specs')"));
  assert.ok(src.includes('setFieldErrors(old => old.filter'));
});

test('v4 neutral wrapping color tags, token-only compatible CSS, independent table scrolling and compact price cards', () => {
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx', 'utf8');
  const css = fs.readFileSync('apps/web/src/v2/pages/products/products.css', 'utf8');
  assert.ok(src.includes('renderTag:') && src.includes('closable={tag.closable} onClose={tag.onClose}'));
  assert.ok(src.includes('showColorSwatch showCode ariaLabel="颜色"'));
  assert.match(css, /\.nj-prod-color-select \.arco-select-view \{ max-height: 118px; overflow-y: auto/);
  assert.match(css, /box-shadow: inset 0 0 0 1px rgba\(0, 0, 0, 0.14\)/);
  assert.doesNotMatch(css, /:is\(|:has\(|:not\([^)]*,/);
  assert.ok(css.includes('@supports not (container-type: inline-size)'));
  assert.match(css, /\.nj-prod-tab-body.is-specs \{[^}]*overflow: hidden/);
  assert.match(css, /\.nj-prod-barcode-panel \{[^}]*flex: 1 1 0%; min-height: 0/);
  assert.match(css, /\.nj-prod-barcode-table > \.nj-table-surface \{[^}]*overflow: auto/);
  assert.match(css, /\.nj-prod-barcode-panel > \.nj-pagination-footer \{ height: 44px/);
  assert.match(css, /\.nj-prod-price-card \{ width: 100%; border: 1px solid var\(--nj-color-border\).*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.nj-prod-price-row \.nj-money-input \{ width: 168px; flex: 0 0 168px/);
  assert.match(css, /\.nj-prod-tree-search \.arco-input-inner-wrapper \{ height: 32px; font-size: 13px/);
  assert.ok(src.includes('PRODUCT_PRICE_FIELDS.slice(0, 5)') && src.includes('PRODUCT_PRICE_FIELDS.slice(5)'));
});

test('v4 real garment swatches prioritize specific compound names before generic colors', () => {
  const cases = { 花蓝色: '#4b74a6', 上青色: '#243b5c', 雅白: '#f7f6f2', 青花蓝: '#34639c', 黑湖蓝: '#1e465c', 灰蓝: '#6c859c', 灰绿: '#6e8273', 花驼: '#a88660', 黄咖: '#8f6438', 深灰: '#52565e', 燕麦米: '#ddd4c2', 靓红: '#d6323b', 大红: '#c2262a', 暖黄: '#e3b64b' };
  for (const [name, hex] of Object.entries(cases)) assert.equal(resolveColorSwatchHex(name), hex);
});

test('v4 old empty supplier/year/seasons may remain empty, originally populated fields cannot be cleared, creation is strict', () => {
  const old = { productCode: 'STYLE1234567', name: '针织衫', categoryId: 'cat', supplierId: null, year: null, seasonIds: [], systemItemCode: '1234567' };
  const full = { ...old, supplierId: 'sup', year: 2026, seasonIds: ['spring'] };
  assert.deepEqual(historicalEmptyFields(old), ['供应商', '年份', '季节']);
  assert.deepEqual(validateEditRequiredFields(old, old), []);
  assert.deepEqual(validateEditRequiredFields(old, full), ['年份', '供应商', '季节']);
  assert.deepEqual(validateCreateRequiredFields(old, true), ['年份', '供应商', '季节']);
  assert.deepEqual(validateEditRequiredFields({ ...old, name: '', categoryId: '' }, old), ['商品名称', '商品分类']);
  assert.deepEqual(validateCreateRequiredFields(old, true, { supplier: false, year: false }), ['季节']);
});

test('v4 four barcode filters combine across all SKU pages and match every retained barcode before slicing', () => {
  const rows = Array.from({ length: 121 }, (_, i) => ({ colorId: i > 99 ? 'blue' : 'black', fitId: i % 2 ? 'B' : 'A', sizeId: i % 3 ? 'L' : 'M', codes: [{ barcode: `MAIN-${i}` }, { barcode: `OLD-${i}` }, { barcode: `COMPAT-${i}` }] }));
  const filter = { colors: ['blue'], fits: ['A'], sizes: ['L'], search: 'COMPAT-104' };
  assert.deepEqual(rows.filter(r => matchesBarcodeFilters(r, r.codes, filter)), [rows[104]]);
  assert.equal(rows.slice(0, 50).filter(r => matchesBarcodeFilters(r, r.codes, filter)).length, 0);
  for (const mismatch of [{ colors: ['black'] }, { fits: ['B'] }, { sizes: ['M'] }, { search: 'none' }]) assert.equal(matchesBarcodeFilters(rows[104]!, rows[104]!.codes, { ...filter, ...mismatch }), false);
  assert.equal(rows.filter(r => matchesBarcodeFilters(r, r.codes, { colors: [], fits: [], sizes: [], search: '' })).length, 121);
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductBarcodesStockV2.tsx', 'utf8');
  assert.ok(src.includes('UiFilterSelect') && src.includes('搜索主条码或历史旧码…') && src.includes('>重置</UiButton>'));
  assert.ok(src.includes('records.length >= res.total') && src.includes('skus.length >= res.totalSkus'));
  assert.ok(src.includes("header: '历史兼容条码'") && src.includes('nj-sticky-action-th') && src.includes('nj-sticky-action-td'));
  assert.ok(src.includes('UiCheckbox') && src.includes('补齐单条主条码') && src.includes('补齐缺失主条码'));
  assert.ok(src.includes('UiActionMenu label="操作"') && src.includes('td-section-bar') && src.includes('td-section-sub'));
});

test('v4 header removes unrelated navigation, restores delete confirmation and online icon copy feedback; mobile uploads block leaving', () => {
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx', 'utf8');
  const media = fs.readFileSync('apps/web/src/v2/pages/products/ProductMediaPanelsV2.tsx', 'utf8');
  const css = fs.readFileSync('apps/web/src/v2/pages/products/products.css', 'utf8');
  assert.doesNotMatch(src, /查库存|去打吊牌|更多 ▾/);
  assert.ok(src.includes('status="danger"') && src.includes('删除商品？') && src.includes("action: 'DELETE'"));
  assert.ok(src.includes("if (deleteOpen && (writeState.phase === 'uncertain' || writeState.phase === 'checking' || needsBaseline)) setDeleteOpen(false)"));
  assert.ok(src.includes("writeState.phase === 'rejected' && writeState.command?.action === 'DELETE' && !needsBaseline"));
  assert.ok(src.includes("writeState.command?.action === 'DELETE' ? '重新删除' : '重新保存'"));
  assert.ok(src.indexOf('>删除商品</UiButton>') < src.indexOf("'保存建档' : '保存修改'"));
  assert.equal((src.match(/<ProductCodeCopy code=/g) ?? []).length, 2);
  assert.ok(src.includes('1600') && src.includes('已复制款号') && src.includes('M3.5 8.5 6.5 11.5 12.5 4.5'));
  assert.match(css, /\.nj-prod-copy-icon \{[^}]*width: 22px; height: 22px; padding: 0; border: 0/);
  assert.ok(src.includes('onBusyChange={setMobileBusy}') && src.includes('|| mobileBusy'));
  assert.ok(media.includes('p.onBusyChange?.(Boolean(busyKey))') && media.includes('p.onBusyChange?.(false)'));
});

test('v4 all controls align strictly to local v2/ui spec: filter placeholders, no double-indent, locked input padding, UiSelect supplier, clean season popup', () => {
  const drawer = fs.readFileSync('apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx', 'utf8');
  const barcodes = fs.readFileSync('apps/web/src/v2/pages/products/ProductBarcodesStockV2.tsx', 'utf8');
  const panels = fs.readFileSync('apps/web/src/v2/pages/products/CataloguePanelsV2.tsx', 'utf8');
  const sidebar = fs.readFileSync('apps/web/src/v2/pages/products/ProductCategorySidebarV2.tsx', 'utf8');
  const css = fs.readFileSync('apps/web/src/v2/pages/products/products.css', 'utf8');
  assert.ok(barcodes.includes('placeholder={`全部${label}`}') && barcodes.includes('allLabel={`全部${label}`}'));
  assert.doesNotMatch(drawer, /nj-prod-tab-body td-doc-meta/);
  assert.doesNotMatch(css, /\.nj-prod-barcode-table \{[^}]*margin: 0 20px/);
  for (const src of [drawer, barcodes, panels, sidebar]) assert.doesNotMatch(src, /<UiFilterInput[^>]*allowClear=\{(?:false|isNew)\}/);
  assert.match(css, /\.nj-prod-form-surface \.nj-filter-control > \.arco-input \{[^}]*padding: 0 var\(--nj-space-8\) 0 var\(--nj-space-9\)/);
  assert.ok(drawer.includes('<UiSelect ariaLabel="供应商"') && drawer.includes('popupMinWidth={360}'));
  assert.ok(drawer.includes('kind="seasons" mode="multiple" popupPosition="br"'));
  assert.ok(drawer.includes("isMulti ? 'nj-select-panel' : 'nj-select-panel nj-select-panel--single'"));
  assert.ok(drawer.includes('p.showCode && it.code'));
  assert.ok(drawer.includes('nj-prod-cascader-popup'));
  assert.ok(css.indexOf('.nj-prod-price-card { width: 100%') < css.indexOf('@media (max-width: 960px)'));
  assert.ok(barcodes.includes('function BarcodeCopyIcon') && barcodes.includes('<BarcodeCopyIcon code={main.barcode}') && barcodes.includes('<BarcodeCopyIcon code={r.main.barcode}'));
  assert.ok(!barcodes.includes("label: '复制主条码'"));
  const list = fs.readFileSync('apps/web/src/v2/pages/products/ProductsPageV2.tsx', 'utf8');
  assert.ok(list.includes('prevInitialRouteRef') && !list.includes('[p.initialRoute, canCreate, p.onRouteChange]'));
  assert.ok(list.includes("openDrawer({ mode: 'view', id })") && list.includes("e.stopPropagation(); openProduct(row.id)"));
  assert.ok(list.includes("onSwitchToEdit: () => openDrawer({ mode: 'edit', id: drawerState.id })"));
  assert.ok(drawer.includes('<ReadOnlyProductWorkbench\n        key={p.productId}') && drawer.includes('onClick={p.onSwitchToEdit}>编辑</UiButton>'));
});

test('retouched downloads include every role, color and unclassified image exactly once', () => {
  const images = [
    ...Array.from({ length: 5 }, (_, i) => ({ id: `main-${i}`, role: 'MAIN', colorId: null })),
    { id: 'white', role: 'WHITE_BACKGROUND', colorId: null }, { id: 'tag', role: 'HANG_TAG', colorId: null },
    { id: 'detail', role: 'DETAIL', colorId: null }, { id: 'blue-1', role: 'COLOR', colorId: 'blue' },
    { id: 'blue-2', role: 'COLOR', colorId: 'blue' }, { id: 'old-color', role: 'COLOR', colorId: 'old' },
    { id: 'no-color', role: 'COLOR', colorId: null }, { id: 'unclassified', role: null, colorId: null },
  ];
  const list = buildRetouchedDownloadList(images, 'STYLE', [{ id: 'blue', label: '蓝色' }]);
  assert.equal(list.length, images.length);
  assert.deepEqual(list.map(row => row.img), images);
  assert.equal(new Set(list.map(row => row.filename)).size, images.length);
  assert.equal(list[8]?.filename, 'STYLE_颜色图_蓝色_1.jpg');
  assert.equal(list[9]?.filename, 'STYLE_颜色图_蓝色_2.jpg');
  assert.equal(list[12]?.filename, 'STYLE_未分类_1.jpg');
  assert.equal(buildRetouchedDownloadList(images, '', null).length, images.length);
  assert.deepEqual(buildRetouchedDownloadList([], 'STYLE', null), []);
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductMediaPanelsV2.tsx', 'utf8');
  const css = fs.readFileSync('apps/web/src/v2/pages/products/products.css', 'utf8');
  assert.match(src, /const retouchedDownloadList = useMemo\([\s\S]*?buildRetouchedDownloadList\(p.images, p.styleCode, p.colors\)/);
  assert.ok(src.includes('全部下载精修图（${retouchedDownloadList.length}）'));
  assert.doesNotMatch(src + css, /nj-prod-retouched-top-grid|封面 · 限 1 张|点击放大预览，右上角可替换或删除/);
  assert.match(src, /RETOUCHED_ROLE_LIST.map[\s\S]*?nj-prod-media-card[\s\S]*?renderAddTile\(role, null, `添加\$\{label\}`\)/);
  assert.match(css, /\.nj-prod-photo-tile \{[^}]*width: 102px; height: 102px/);
});
