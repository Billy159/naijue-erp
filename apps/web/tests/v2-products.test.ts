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

test('unified redesign guard: no custom grey inputs, no summary strip, 3-tab drawer, UiMoneyInput & UiSwitch adopted', () => {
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
  assert.ok(!barcodeSrc.includes('历史 / 兼容条码'), 'barcode table must not render a dedicated old-barcode column');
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
  assert.match(cssSrc, /\.nj-prod-label\s*\{[^}]*height:\s*20px/, 'products.css must fix .nj-prod-label height to 20px so style code and product name inputs align');
  assert.ok(listSrc.includes('nj-sticky-action-th') && listSrc.includes('nj-sticky-action-td'), 'ProductsPageV2 must use V2 sticky action column');
  assert.ok(listSrc.includes('formatProductPrice(row.retailPrice)'), 'ProductsPageV2 retail price cell must omit ¥ and format with 2 decimals');
  assert.ok(listSrc.includes('if (wasEdit && success) {') && listSrc.includes('runListQuery({ ...success.parameters })'), 'Editing a product must preserve current page instead of jumping back to page 1');
  assert.ok(listSrc.includes('drawerBusyBlockRef') && listSrc.includes('blockedReason:'), 'ProductsPageV2 leave guard must distinguish saving/uploading state and clean up on unmount');
  assert.ok(!drawerSrc.includes('删除商品'), 'ProductWorkbenchDrawerV2 must not add a delete-product button (V04)');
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

test('drawer tabs stay title-only except missing-barcode warning; edit save blocks missing basics', () => {
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx', 'utf8');
  const tabs = src.split('\n').filter(line => line.includes('<Tabs.TabPane'));
  assert.equal(tabs.length, 6);
  assert.equal(tabs.filter(line => line.includes('title="商品图片"')).length, 2);
  assert.ok(tabs.every(line => !/nj-prod-tab-meta|previewSkuCount|skuCount|精修|实拍/.test(line)));
  assert.match(tabs.join('\n'), /missingMainCount > 0.*缺 \{missingMainCount\} 码/);
  for (const label of ['款号', '商品名称', '商品分类', '供应商', '年份', '季节', '颜色', '版型', '尺码组']) {
    assert.ok(src.includes(`${label}<i className="nj-prod-req">*</i>`), `${label} must always show required star`);
  }
  assert.ok(src.includes('系统货号{isNew ? <i className="nj-prod-req">*</i> : null}'));
  assert.match(src, /isNew \? validateCreateRequiredFields\(values, true\) : validateEditRequiredFields\(values\)/);
  assert.match(src, /if \(missingBase.length \|\| missingSpec.length\) \{\s*setError\(`请补全必填资料：[\s\S]*?setActiveTab\('main'\);\s*return;/);
  assert.doesNotMatch(src, /精修图 · 对外展示|手机实拍图 · 内部拍照/);
});

test('product multiselect uses V2 filter resets, removable neutral tags and color swatches', () => {
  const src = fs.readFileSync('apps/web/src/v2/pages/products/ProductWorkbenchDrawerV2.tsx', 'utf8');
  const css = fs.readFileSync('apps/web/src/v2/pages/products/products.css', 'utf8');
  assert.ok(src.includes('<div className="nj-theme nj-filter-control">'));
  assert.match(src, /suffixIcon=\{[\s\S]*?nj-original-caret[\s\S]*?width="12" height="12"/);
  assert.ok(src.includes('showColorSwatch maxTagCount={2}'));
  assert.ok(src.includes('renderTag:') && src.includes('closable={tag.closable} onClose={tag.onClose}'));
  assert.ok(src.includes("'__arco_value_tag_placeholder'") && src.includes('!optionMap.has(key)'), 'color renderTag must render Arco overflow placeholder as plain label without swatch dot');
  assert.doesNotMatch(src, /singleLineSummary|已选 \$\{n\} 色/);
  assert.ok(src.includes('selection.colors.length >= 2 ? ('));
  assert.ok(src.includes('specs && specs.colors.length >= 2 ? ('));
  assert.match(css, /\.nj-prod-form-surface \.nj-filter-control \.arco-select-tag \.arco-tag-close-btn \{ display: inline-flex; align-items: center; color: var\(--nj-color-text-muted\)/);
  assert.match(css, /\.nj-prod-form-surface \.nj-filter-control \.arco-select-tag \{ height: 20px; line-height: 18px;/);
  assert.doesNotMatch(css, /:is\(|:not\([^)]*,/);
  assert.doesNotMatch(css.split('\n').filter(line => line.includes('nj-prod-multiselect')).join('\n'), /height: auto/);
  assert.ok(css.includes('@supports not (container-type: inline-size)'));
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
