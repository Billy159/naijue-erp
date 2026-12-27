import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { defaultDisplaySettings, emptyInventoryFilter, type InventoryParameters, type InventoryProduct } from '../src/inventory/contracts.ts';
import { createIndependentInventoryTotal, type IndependentTotalState } from '../src/inventory/independent-total.ts';
import type { InventoryLedgerEntry } from '../src/inventory/ledger-contracts.ts';
import { inventoryOutputScope } from '../src/inventory/output-adapter.ts';
import { ReadContext } from '../src/loading/read-scope.ts';
import {
  canViewProductSupplier,
  inventoryFilterWithoutSupplier,
  inventoryParametersWithoutSupplier,
} from '../src/products/product-supplier-visibility.ts';
import { parseInventoryCandidateQuery, parseInventoryQuery } from '../../../packages/application/src/inventory-query-validation.ts';
import { canAccessRoute, resolveV2Hash, type V2RouteDefinition } from '../src/v2/app/route-registry-core.ts';
import { computeProductTagCount } from '../src/v2/ui/product-tag-layout.ts';
import {
  buildCategoryFilterChoices,
  buildCategoryTree,
  canOpenLedgerSource,
  collectAllColorFoldKeys,
  collectPageColorSummaries,
  computeVisibleTagCount,
  effectiveInventoryDisplaySettings,
  filterColorsSignature,
  formatInventoryRouteHash,
  mergeInventoryDisplaySettingsUpdate,
  normalizeCategoryTreeIds,
  normalizeFilterSelectionIds,
  parseInventoryRouteHash,
  readInventoryDisplayPreferences,
  readLastInventoryQuerySnapshot,
  resolveInventoryViewLevel,
  saveInventoryDisplayPreferences,
  saveLastInventoryQuerySnapshot,
  toggleCategoryTreeChild,
  toggleCategoryTreeParent,
  type InventoryRouteState,
} from '../src/v2/pages/inventory/preferences.ts';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(k: string) { return map.has(k) ? map.get(k)! : null; },
    key(i: number) { return [...map.keys()][i] ?? null; },
    removeItem(k: string) { map.delete(k); },
    setItem(k: string, v: string) { map.set(k, String(v)); },
  };
}

test('inventory route hash parser/formatter handles plain list and single-product deep link', () => {
  assert.deepEqual(parseInventoryRouteHash('#inventory'), { mode: 'list' });
  assert.deepEqual(parseInventoryRouteHash('#inventory?productId=prod-1&productLabel=NJ2601'), {
    mode: 'list',
    productContext: { id: 'prod-1', label: 'NJ2601' },
  });
  assert.deepEqual(parseInventoryRouteHash('#inventory?productId=prod-2'), {
    mode: 'list',
    productContext: { id: 'prod-2', label: 'prod-2' },
  });
  assert.deepEqual(parseInventoryRouteHash('#inventory?productId='), { mode: 'list' });

  assert.equal(formatInventoryRouteHash({ mode: 'list' }), '#inventory');
  assert.equal(
    formatInventoryRouteHash({ mode: 'list', productContext: { id: 'prod-1', label: 'NJ2601' } }),
    '#inventory?productId=prod-1&productLabel=NJ2601',
  );
  assert.equal(
    formatInventoryRouteHash({ mode: 'list', productContext: { id: 'prod-2', label: 'prod-2' } }),
    '#inventory?productId=prod-2',
  );
});

test('inventory route registry allows ADMIN, WAREHOUSE, SALESPERSON, and FINANCE and dispatches V2 vs legacy ledger sources', () => {
  for (const role of ['ADMIN', 'WAREHOUSE', 'SALESPERSON', 'FINANCE']) {
    assert.equal(canAccessRoute('inventory', { role }), true, `role ${role} should access inventory`);
  }

  const registry: readonly V2RouteDefinition<any, string>[] = [
    {
      key: 'transfer',
      label: '调拨单',
      defaultHash: '#transfer',
      matchPath: p => p === 'transfer' || p.startsWith('transfer/'),
      parseHash: () => ({ mode: 'list' }),
      formatHash: () => '#transfer',
      canAccess: s => canAccessRoute('transfer', s),
      prompts: { documentLabel: '调拨单', leaveTitle: '', leaveBody: '', passwordTitle: '', passwordBody: '', logoutTitle: '', logoutBody: '', forbiddenMessage: '' },
      component: 'TransferPageV2',
    },
    {
      key: 'inventory',
      label: '库存状况表',
      defaultHash: '#inventory',
      matchPath: p => p === 'inventory',
      parseHash: parseInventoryRouteHash,
      formatHash: (s: InventoryRouteState) => formatInventoryRouteHash(s),
      canAccess: s => canAccessRoute('inventory', s),
      prompts: { documentLabel: '库存状况表', leaveTitle: '', leaveBody: '', passwordTitle: '', passwordBody: '', logoutTitle: '', logoutBody: '', forbiddenMessage: '' },
      component: 'InventoryPageV2',
    },
  ];

  // Transfer source resolves inside /v2/
  const transferRes = resolveV2Hash('#transfer/view/tr-100', registry);
  assert.equal(transferRes.kind, 'v2');
  assert.equal(transferRes.entry.key, 'transfer');

  // Unmigrated sales/purchase routes fall back to legacy /#
  const salesRes = resolveV2Hash('#sales/view/so-100', registry);
  assert.equal(salesRes.kind, 'legacy');
  assert.equal(salesRes.legacyUrl, '/#sales/view/so-100');

  const invDeepLink = resolveV2Hash('#inventory?productId=p-1&productLabel=A01', registry);
  assert.equal(invDeepLink.kind, 'v2');
  assert.equal(invDeepLink.entry.key, 'inventory');
  assert.deepEqual(invDeepLink.routeState, { mode: 'list', productContext: { id: 'p-1', label: 'A01' } });
});

test('supplier visibility hides supplier settings and strips supplier filter for SALESPERSON and FINANCE without mutating stored preference', () => {
  assert.equal(canViewProductSupplier({ role: 'ADMIN' }), true);
  assert.equal(canViewProductSupplier({ role: 'WAREHOUSE' }), true);
  assert.equal(canViewProductSupplier({ role: 'SALESPERSON' }), false);
  assert.equal(canViewProductSupplier({ role: 'FINANCE' }), false);

  const raw = { ...defaultDisplaySettings, supplier: true, fit: true };
  assert.equal(effectiveInventoryDisplaySettings(raw, true).supplier, true);
  assert.equal(effectiveInventoryDisplaySettings(raw, false).supplier, false);

  // When a non-permitted view updates another toggle, stored supplier flag is preserved
  const updated = mergeInventoryDisplaySettingsUpdate(raw, { ...raw, supplier: false, subtotal: true }, false);
  assert.equal(updated.supplier, true);
  assert.equal(updated.subtotal, true);

  const filterWithSupplier = {
    ...emptyInventoryFilter(),
    suppliers: [{ id: 'sup-1', label: '杭州某厂' }],
  };
  assert.equal(inventoryFilterWithoutSupplier(filterWithSupplier, false).suppliers.length, 0);
  assert.equal(inventoryFilterWithoutSupplier(filterWithSupplier, true).suppliers.length, 1);

  const params: InventoryParameters = { filter: filterWithSupplier, page: 1, pageSize: 100 };
  assert.equal(inventoryParametersWithoutSupplier(params, false).filter.suppliers.length, 0);
});

test('display preferences and last-query snapshot persist cleanly per account', () => {
  const prevLocalDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevSessionDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: makeMemoryStorage() });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: makeMemoryStorage() });
    assert.deepEqual(readInventoryDisplayPreferences('acc-1'), defaultDisplaySettings);

    saveInventoryDisplayPreferences('acc-1', { ...defaultDisplaySettings, fit: true, subtotal: true, supplier: true });
    assert.equal(readInventoryDisplayPreferences('acc-1').fit, true);
    assert.equal(readInventoryDisplayPreferences('acc-1').subtotal, true);
    assert.equal(readInventoryDisplayPreferences('acc-1').supplier, true);
    // Isolated per account
    assert.equal(readInventoryDisplayPreferences('acc-2').fit, false);

    // Corrupted JSON falls back gracefully
    globalThis.localStorage.setItem('naijue:inventory-display:v1:acc-bad', '{invalid');
    assert.deepEqual(readInventoryDisplayPreferences('acc-bad'), defaultDisplaySettings);

    // Last query snapshot round-trip
    const snap: InventoryParameters = {
      filter: { ...emptyInventoryFilter(), products: [{ id: 'p-1', label: 'NJ001' }] },
      page: 2,
      pageSize: 200,
    };
    saveLastInventoryQuerySnapshot('acc-1', snap);
    assert.deepEqual(readLastInventoryQuerySnapshot('acc-1'), snap);
    assert.equal(readLastInventoryQuerySnapshot('acc-2'), null);
    saveLastInventoryQuerySnapshot('acc-1', null);
    assert.equal(readLastInventoryQuerySnapshot('acc-1'), null);
  } finally {
    if (prevLocalDesc) {
      Object.defineProperty(globalThis, 'localStorage', prevLocalDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
    if (prevSessionDesc) {
      Object.defineProperty(globalThis, 'sessionStorage', prevSessionDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'sessionStorage');
    }
  }
});

test('buildCategoryFilterChoices orders parent categories before children with parent meta and excludes disabled categories', () => {
  const choices = buildCategoryFilterChoices([
    { id: 'c-child-1', label: '连衣裙', parentId: 'c-root-1', parentLabel: '女装', depth: 1 },
    { id: 'c-root-1', label: '女装', parentId: null, depth: 0 },
    { id: 'c-disabled', label: '旧分类', parentId: null, depth: 0, disabled: true },
    { id: 'c-root-2', label: '男装', parentId: null, depth: 0 },
  ]);

  assert.deepEqual(
    choices.map(c => ({ value: c.value, label: c.label, meta: c.meta })),
    [
      { value: 'c-root-1', label: '女装', meta: undefined },
      { value: 'c-child-1', label: '连衣裙', meta: '女装' },
      { value: 'c-root-2', label: '男装', meta: undefined },
    ],
  );
  assert.equal(choices[1]!.search, '女装 连衣裙');
});

test('canOpenLedgerSource enforces document kind, non-null IDs, and role restrictions (including FINANCE transfer block)', () => {
  const makeEntry = (kind: string, sourceNumber: string | null = 'DOC-001', nullableId = false): InventoryLedgerEntry => {
    const source =
      kind === 'HISTORY_REVISION' ? { kind: 'HISTORY_REVISION', documentKind: 'SALES', salesId: 's-1' }
      : kind === 'SALES' ? { kind: 'SALES', salesId: nullableId ? null : 's-1', salesLineId: 'sl-1', endpoint: 'SALES_WAREHOUSE' }
      : kind === 'TRANSFER' ? { kind: 'TRANSFER', transferId: nullableId ? null : 't-1', transferLineId: 'tl-1', endpoint: 'FROM' }
      : kind === 'PURCHASE' ? { kind: 'PURCHASE', purchaseId: nullableId ? null : 'p-1', purchaseLineId: 'pl-1', endpoint: 'PURCHASE_WAREHOUSE' }
      : { kind };
    return { id: 'l-1', source, display: { sourceNumber } } as unknown as InventoryLedgerEntry;
  };

  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'SALESPERSON' }), true);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'ADMIN' }), true);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'FINANCE' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('SALES'), { role: 'SALESPERSON' }), true);
  assert.equal(canOpenLedgerSource(makeEntry('SALES'), { role: 'FINANCE' }), true);
  assert.equal(canOpenLedgerSource(makeEntry('HISTORY_REVISION'), { role: 'ADMIN' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('CUTOFF_BASELINE'), { role: 'ADMIN' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('STOCKTAKE'), { role: 'ADMIN' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER', null), { role: 'ADMIN' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER', 'TR-1', true), { role: 'ADMIN' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('SALES', 'SO-1', true), { role: 'ADMIN' }), false);

  // PURCHASE only allowed for ADMIN / WAREHOUSE
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'ADMIN' }), true);
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'WAREHOUSE' }), true);
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'SALESPERSON' }), false);
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'FINANCE' }), false);

});

test('normalizeFilterSelectionIds normalizes full selection to empty (all) and rejects partial selections over 100', () => {
  assert.deepEqual(normalizeFilterSelectionIds(['a', 'b', 'a'], 10, 100), { ok: true, ids: ['a', 'b'] });
  // Selecting all 150 choices normalizes cleanly to [] ("all") so backend 100-item cap is never violated
  const all150 = Array.from({ length: 150 }, (_, i) => `id-${i}`);
  assert.deepEqual(normalizeFilterSelectionIds(all150, 150, 100), { ok: true, ids: [] });
  // Selecting 101 out of 150 is rejected with message
  const partial101 = Array.from({ length: 101 }, (_, i) => `id-${i}`);
  const rejected = normalizeFilterSelectionIds(partial101, 150, 100);
  assert.equal(rejected.ok, false);
});

test('independent inventory total supports async fetch, error capture, and clean retry', async () => {
  const ctx = new ReadContext({ accountId: 'acc-1', sessionRevision: '1', permissionRevision: '1', role: 'ADMIN' });
  const scope = ctx.createScope('v2-inventory:test');
  const states: IndependentTotalState[] = [];
  let calls = 0;

  const reader = {
    async readInventory() { throw new Error('unused'); },
    async readCandidates() { throw new Error('unused'); },
    async readTotal() {
      calls++;
      if (calls === 1) throw new Error('network error');
      return { knownQuantity: '1280', completeness: 'complete' as const, unknownCells: 0 };
    },
  };

  const controller = createIndependentInventoryTotal(scope, reader, s => states.push(s), () => {});
  const params: InventoryParameters = { filter: emptyInventoryFilter(), page: 1, pageSize: 100 };

  await controller.start(params);
  assert.equal(states[states.length - 1]?.phase, 'error');

  await controller.start(params);
  const last = states[states.length - 1];
  assert.equal(last?.phase, 'ready');
  if (last?.phase === 'ready') {
    assert.equal(last.total.knownQuantity, '1280');
  }
  scope.dispose();
});

test('V2 inventory files and ProductPicker guardrails: pure V2, remote batch paste fixes, and registry wiring', () => {
  const root = process.cwd();
  const invDir = path.join(root, 'apps/web/src/v2/pages/inventory');
  const files = fs.readdirSync(invDir);

  for (const file of files) {
    const content = fs.readFileSync(path.join(invDir, file), 'utf8');
    assert.ok(!content.includes('SourceDialog'), `${file} must not import legacy SourceDialog`);
    assert.ok(!content.includes('SourceControl'), `${file} must not import legacy SourceControl`);
    assert.ok(!content.includes('inventory-polish.css'), `${file} must not import legacy inventory-polish.css`);
    assert.ok(!content.includes('inventory-query.css'), `${file} must not import legacy inventory-query.css`);
  }

  const registrySrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/app/registry.ts'), 'utf8');
  assert.ok(registrySrc.includes("key: 'inventory'"), 'registry.ts must register inventory');
  assert.ok(registrySrc.includes("key: 'transfer'"), 'registry.ts must keep transfer');

  const pickerSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/ProductPicker.tsx'), 'utf8');
  assert.ok(pickerSrc.includes('!hasRemoteSearch && products.length>0'), 'ProductPicker must not display 全部商品 in remote search mode');
  assert.ok(pickerSrc.includes('pasteCtrl.current?.abort()'), 'ProductPicker must abort prior remote batch paste');
  assert.ok(pickerSrc.includes('if(!open)setOpen(true)'), 'ProductPicker must open popup to show batch paste progress/results');
  assert.ok(!pickerSrc.includes('raw.toLowerCase().split'), 'ProductPicker must preserve original casing when splitting pasted codes');
  assert.ok(pickerSrc.includes('searchPage(rawQ,'), 'ProductPicker must pass case-preserved rawQ to remote searchPage');

  const invCss = fs.readFileSync(path.join(invDir, 'inventory.css'), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(invCss), 'inventory.css must use pure --nj-* design tokens without hardcoded hex colors');

  for (const file of files) {
    const content = fs.readFileSync(path.join(invDir, file), 'utf8');
    assert.ok(!content.includes('td-modal-meta-line'), `${file} must not borrow transfer-only class td-modal-meta-line`);
    assert.ok(!content.includes('td-skel-side'), `${file} must not borrow transfer-only class td-skel-side`);
    assert.ok(!content.includes('type="radio"'), `${file} must use Arco Radio instead of native input[type=radio]`);
  }
  const ledgerSrc = fs.readFileSync(path.join(invDir, 'InventoryLedgerDrawerV2.tsx'), 'utf8');
  assert.ok(ledgerSrc.includes('unrecordedLedgerBalance(entry.eventKind, entry.source.kind)') && ledgerSrc.includes('所选时段暂无库存变动，可拉宽业务日期再查'));
  assert.ok(ledgerSrc.includes('UiDateRange'), 'InventoryLedgerDrawerV2 must use shared UiDateRange');

  const pageSrc = fs.readFileSync(path.join(invDir, 'InventoryPageV2.tsx'), 'utf8');
  assert.ok(pageSrc.includes('label="导出 Excel"') && pageSrc.includes('暂未算出合计'));
  assert.ok(!pageSrc.includes('查询全部库存'), 'Initial empty state must not show redundant 查询全部库存 button');
  assert.ok(pageSrc.includes('Radio.Group'), 'InventoryPageV2 must use Arco Radio.Group for view level toggle');
  assert.ok(!pageSrc.includes('inv-v2-toolbar'), 'InventoryPageV2 must use 4-layer layout without extra middle toolbar');
  assert.ok(!pageSrc.includes('这次的查询条件'), 'InventoryPageV2 must not render redundant scope summary modal');
  assert.ok(!pageSrc.includes('>刷新<'), 'InventoryPageV2 must not render redundant Refresh button in header');
  assert.ok(!pageSrc.includes('inv-v2-settings-grid'), 'Display settings must use single-column aligned list');
  assert.ok(pageSrc.includes('清除颜色筛选'), 'Empty state must expose a color-filter clear action when colors filter returns 0 rows');
  assert.ok(!pageSrc.includes('useWarehouseHistory'), 'Inventory warehouse picker must not show 最近使用 history section');
  assert.ok(!pageSrc.includes('recentIds='), 'Inventory warehouse picker must not pass recentIds');
  assert.ok(pageSrc.includes('搜索供应商名称、编码或城市'), 'Inventory supplier filter must support searching by name, code, or city');
  assert.ok(pageSrc.includes('captureOverlayReturn') && pageSrc.includes('restoreOverlayReturn'), 'InventoryPageV2 must save and restore matrix focus and scroll position across overlays');
  assert.ok(pageSrc.includes('selectedSuppliers: draft.suppliers'), 'InventoryPageV2 must pass selectedSuppliers to preserve tags on category change');

  const adaptersSrc = fs.readFileSync(path.join(invDir, 'adapters.ts'), 'utf8');
  assert.ok(adaptersSrc.includes('buildSupplierChoice'), 'Inventory supplier choices must reuse buildSupplierChoice with city meta');
  assert.ok(adaptersSrc.includes('Promise.allSettled'), 'useInventoryCandidates must isolate per-dimension candidate load failures with Promise.allSettled');
  assert.ok(adaptersSrc.includes("fetchAllCandidates(p.inventoryReader, 'supplier', p.scope, signal, { categoryIds: stableSupplierCategoryIds })"), 'Supplier candidates must be linked to selected categories');
  assert.ok(!adaptersSrc.includes('MAX_CANDIDATE_PAGES = 25'), 'Candidate paging must not cap at 500 items');
  assert.ok(adaptersSrc.includes('if (isAccessDenied(err)) throw err;'), 'Product detail sub-reads must propagate 401/403 instead of swallowing them');
  assert.ok(adaptersSrc.includes('searchSuppliers') && adaptersSrc.includes('searchYears') && adaptersSrc.includes('searchSeasons'), 'Inventory candidates must support remote search for suppliers, years, and seasons');
  assert.ok(!pageSrc.includes('全部版型'), 'InventoryPageV2 must remove the 版型 filter control');
  assert.ok(pageSrc.includes('showYear ? [{') && pageSrc.includes('placeholder="全部年份"'), 'InventoryPageV2 must gate the 年份 filter control behind showYear');
  assert.ok(adaptersSrc.includes("p.showYear ? fetchAllCandidates(p.inventoryReader, 'year', p.scope, signal) : Promise.resolve([])"), 'useInventoryCandidates must skip year candidate reads when showYear is false');
  assert.ok(pageSrc.includes('!candidates.supplierCategoryScoped'), 'Category-scoped supplier list must never falsely collapse to all suppliers');
  assert.ok(pageSrc.includes('onRemoteSearch={candidates.searchSuppliers}'), 'Supplier filter must wire remote code search');

  const filtersSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/filters.tsx'), 'utf8');
  assert.ok(filtersSrc.includes('onRemoteSearch?:'), 'UiFilterSelect must support optional remote search callback');

  const listSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/list.tsx'), 'utf8');
  assert.ok(listSrc.includes('nj-page-size-fixed'), 'UiPagination must render a plain text label instead of a 1-option dropdown when only 1 page size exists');

  const catSelectSrc = fs.readFileSync(path.join(invDir, 'InventoryCategorySelectV2.tsx'), 'utf8');
  assert.ok(catSelectSrc.includes('onChange(isFull ? [] : tree.map(r => r.id))'), 'Category select-all must check all roots and toggle to 取消全选');

  const prodDrawerSrc = fs.readFileSync(path.join(invDir, 'InventoryProductDrawerV2.tsx'), 'utf8');
  assert.ok(prodDrawerSrc.includes('inv-v2-prod-title-left'), 'Product drawer must align title and 暂无精修图 inline per UI spec');
  assert.ok(prodDrawerSrc.includes('inv-v2-prod-copy-icon'), 'Product drawer header must render a subtle copy icon button beside plain style code');
  assert.ok(!invCss.includes('.inv-v2-prod-kv { padding:'), 'Product drawer archive grid must be clean borderless 2-col layout per UI spec');

  const matrixSrc = fs.readFileSync(path.join(invDir, 'InventoryMatrixV2.tsx'), 'utf8');
  assert.ok(matrixSrc.includes('ProductColorHeaderFilter'), 'InventoryMatrixV2 must provide product-scoped color header filter');
  assert.ok(!matrixSrc.includes('全部颜色'), 'ProductColorHeaderFilter must not render a bottom footer bar');
  assert.ok(matrixSrc.includes('compact ? 186 : 212'), 'V2 inventory product identity column must be wide enough for full style codes beside the category badge without wasting horizontal space');
  assert.match(matrixSrc, /compact \? 186 : 212,\s*84,\s*126,\s*68,\s*60,/, 'V2 inventory fixed columns must fit 10 sizes (160/XS..205/6XL) at 1440px without clipping 205/6XL');
  assert.ok(matrixSrc.includes('const minimumSizeWidth = 64;'), 'V2 inventory minimum size column width must stay 64px so 10 sizes fit cleanly at 1440px');
  assert.ok(invCss.includes('.inv-col-total') && invCss.includes('box-shadow: -8px 0 14px -6px'), 'Sticky total column must cast a clear left shadow divider');
  assert.ok(invCss.includes('.inv-mx-table td.is-minus, .inv-mx-table td.is-minus .inv-mx-cell-btn { color: var(--nj-color-text);'), 'Negative inventory quantities must stay primary text color and never turn red');

  const outputSrc = fs.readFileSync(path.join(invDir, 'InventoryOutputModalsV2.tsx'), 'utf8');
  assert.ok(!outputSrc.includes('inv-v2-export-dot'), 'InventoryOutputModalsV2 must not render custom radio dot');
  assert.ok(!outputSrc.includes('inv-v2-export-radio'), 'Inventory export must use native UiActionMenu dropdown instead of radio-card modal');
  assert.ok(pageSrc.includes('<UiActionMenu'), 'InventoryPageV2 must use shared UiActionMenu for export format selection');
  assert.ok(!invCss.includes('inv-v2-export-'), 'inventory.css must not keep obsolete export-card styles');
  assert.ok(invCss.includes('background: var(--nj-color-row-hover)'), 'Normal inventory row hover must use --nj-color-row-hover matching other V2 list tables');
  assert.ok(invCss.includes('.inv-row-total > td { background: var(--nj-color-surface-header)'), 'Product total row must use light --nj-color-surface-header instead of heavy --nj-color-fill');
  assert.ok(invCss.includes('td.inv-col-size.inv-col-hover { background: var(--nj-color-row-hover); }'), 'Vertical column hover must match horizontal row hover (--nj-color-row-hover)');
  assert.ok(invCss.includes(':hover > td.inv-col-size.inv-col-hover { background: var(--nj-color-shortcut-hover); }'), 'Crosshair row+column intersection must stack to deeper --nj-color-shortcut-hover');
  assert.ok(invCss.includes('.inv-row-total:not(.inv-row-folded):not(.inv-row-active) > td.inv-col-size.inv-col-hover'), 'Column hover must preserve active product total row blue highlight');
  assert.ok(!invCss.includes('inv-col-hover { background: var(--nj-color-primary-'), 'Column hover must not clash with bright blue primary fills');
  assert.ok(invCss.includes('.inv-mx-table td .inv-mx-cell-btn:hover, .inv-mx-table td .inv-mx-cell-btn:focus-visible { background: transparent; color: var(--nj-color-primary);'), 'Clickable stock cell hover must stay transparent over crosshair cell and turn both positive and negative numbers primary blue');

  const filterBarSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/FilterBar.tsx'), 'utf8');
  assert.ok(
    filterBarSrc.indexOf('nj-advanced-fields') < filterBarSrc.indexOf('nj-filter-hint'),
    'UiFilterBar must render actionHint below advancedFields so expanded rows are not split',
  );

  assert.ok(!pickerSrc.includes('已匹配并添加'), 'ProductPicker must not render full-width banner on happy-path batch match');
  assert.ok(!pickerSrc.includes('nj-product-note'), 'ProductPicker must not render legacy centered blue note banner');
  assert.ok(pickerSrc.includes('nj-product-skel-row'), 'ProductPicker direct paste loading must use V2 skeleton rows');
  assert.ok(pickerSrc.includes('loading={batchTabLoading}'), 'ProductPicker batch tab submit button must use native Arco loading');
  assert.ok(pickerSrc.includes('nj-product-tag-close'), 'ProductPicker multiple mode must render per-tag delete buttons');
  assert.ok(pickerSrc.includes('computeProductTagCount'), 'ProductPicker multiple mode must adapt visible tag count to input width');
  assert.ok(pickerSrc.includes('if(!fromBatchTab && tokenCount<2)return false;'), 'Single-code Excel paste stays in fuzzy search while multi-row duplicate paste still batch-matches');

  const v2StyleSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/style.css'), 'utf8');
  assert.ok(v2StyleSrc.includes('.nj-v2-login-head > div > span'), 'V2 login subtitle style must not override .nj-v2-login-mark');
  assert.ok(!/\.nj-v2-login-head\s+span\s*\{/.test(v2StyleSrc), 'V2 login CSS must not use descendant .nj-v2-login-head span');
});

test('two-level category tree selection semantics and 3-way view level resolution', () => {
  const tree = buildCategoryTree([
    { id: 'c-tee', label: 'T恤', parentId: null, depth: 0 },
    { id: 'c-tee-l', label: '长袖T恤', parentId: 'c-tee', parentLabel: 'T恤', depth: 1 },
    { id: 'c-tee-s', label: '短袖T恤', parentId: 'c-tee', parentLabel: 'T恤', depth: 1 },
    { id: 'c-shirt', label: '衬衫', parentId: null, depth: 0 },
    { id: 'c-shirt-l', label: '长袖衬衫', parentId: 'c-shirt', parentLabel: '衬衫', depth: 1 },
    { id: 'c-shirt-s', label: '短袖衬衫', parentId: 'c-shirt', parentLabel: '衬衫', depth: 1 },
    { id: 'c-disabled', label: '停用类', parentId: null, depth: 0, disabled: true },
  ]);
  assert.equal(tree.length, 2);
  assert.deepEqual(tree[0]?.children.map(c => c.id), ['c-tee-l', 'c-tee-s']);

  // Checking parent submits only parent ID (collapsed)
  const afterParent = toggleCategoryTreeParent([], 'c-tee', tree);
  assert.deepEqual(afterParent, ['c-tee']);

  // Unchecking one child under selected parent splits into sibling children
  const afterChildUncheck = toggleCategoryTreeChild(afterParent, 'c-tee', 'c-tee-s', tree);
  assert.deepEqual(afterChildUncheck, ['c-tee-l']);

  // Checking remaining sibling auto-collapses back to parent
  const afterAllChildren = toggleCategoryTreeChild(afterChildUncheck, 'c-tee', 'c-tee-s', tree);
  assert.deepEqual(afterAllChildren, ['c-tee']);

  // Selecting all roots normalizes to [] for query submission, while interactive mode keeps all roots checked
  assert.deepEqual(normalizeCategoryTreeIds(['c-tee', 'c-shirt'], tree), []);
  assert.deepEqual(normalizeCategoryTreeIds(['c-tee', 'c-shirt'], tree, false), ['c-tee', 'c-shirt']);

  // 3-way view level resolution
  const colorKeys = new Set(['k1', 'k2']);
  assert.equal(resolveInventoryViewLevel({ productCount: 3, foldProductsCount: 0, foldColors: new Set(), allColorFoldKeys: colorKeys }), 'warehouse');
  assert.equal(resolveInventoryViewLevel({ productCount: 3, foldProductsCount: 0, foldColors: colorKeys, allColorFoldKeys: colorKeys }), 'color');
  assert.equal(resolveInventoryViewLevel({ productCount: 3, foldProductsCount: 3, foldColors: new Set(), allColorFoldKeys: colorKeys }), 'product');
  assert.equal(resolveInventoryViewLevel({ productCount: 3, foldProductsCount: 1, foldColors: new Set(), allColorFoldKeys: colorKeys }), null);

  // Dynamic multi-tag fitting shows all short tags that fit before folding to +N
  assert.equal(computeVisibleTagCount(['T恤', '卫衣'], 209), 2);
  assert.equal(computeVisibleTagCount(['T恤', '卫衣', '毛衫', '夹克', '风衣', '大衣'], 209), 3);
  assert.equal(computeVisibleTagCount(['超长商品分类名称测试测试测试', '卫衣'], 160), 1);

  // ProductPicker multiple-mode adaptive tag fitting shows all codes that fit before folding to +N
  assert.equal(computeProductTagCount(['026MS2133001', '510XF5395661'], 430), 2);
  assert.equal(computeProductTagCount(['377CS5291363', '377CS5291365', '377CS5291366'], 430), 3);
  assert.equal(computeProductTagCount(['377CS5291363', '377CS5291365', '377CS5291366', '377CS5291367'], 430), 2);
  assert.equal(computeProductTagCount(['026MS2133001', '510XF5395661'], 260), 1);
  assert.equal(computeProductTagCount(['026MS2133001', '510XF5395661'], 308, 3), 1);
  assert.equal(computeProductTagCount(['A1', 'B2'], 120), 1);
});

test('color filter validation, product-linked color candidates, output scope, and matrix color summaries/fold keys', () => {
  const colorUuid1 = '00000000-0000-4000-8000-000000000001';
  const colorUuid2 = '00000000-0000-4000-8000-000000000002';
  const prodUuid = '00000000-0000-4000-8000-000000000010';

  const parsedWithColors = parseInventoryQuery({
    page: 1,
    pageSize: 100,
    filter: {
      products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [],
      colors: [{ id: colorUuid1, label: '黑色' }],
    },
  });
  assert.deepEqual(parsedWithColors.filter.colorIds, [colorUuid1]);

  // Backward-compatible: omitting colors still parses cleanly
  const parsedLegacy = parseInventoryQuery({
    page: 1, pageSize: 100,
    filter: { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] },
  });
  assert.equal(parsedLegacy.filter.colorIds, undefined);

  // Color candidate accepts productIds; non-color kind rejects productIds
  const colorCand = parseInventoryCandidateQuery({
    kind: 'color', search: '黑', page: 1, pageSize: 20, selectedIds: [], categoryIds: [], productIds: [prodUuid],
  });
  assert.equal(colorCand.kind, 'color');
  assert.deepEqual(colorCand.productIds, [prodUuid]);
  assert.throws(() => parseInventoryCandidateQuery({
    kind: 'fit', search: '', page: 1, pageSize: 20, selectedIds: [], categoryIds: [], productIds: [prodUuid],
  }));

  const parsedWithYears = parseInventoryQuery({
    page: 1,
    pageSize: 100,
    filter: {
      products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [],
      years: [{ id: '2026', label: '2026年' }, { id: '2025', label: '2025年' }],
    },
  });
  assert.deepEqual(parsedWithYears.filter.years, ['2026', '2025']);
  assert.throws(() => parseInventoryQuery({
    page: 1, pageSize: 100,
    filter: { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [], years: [{ id: '2026', label: '2026年' }, { id: '2026', label: '2026年' }] },
  }));
  const yearCand = parseInventoryCandidateQuery({
    kind: 'year', search: '2026', page: 1, pageSize: 20, selectedIds: ['2026'], categoryIds: [],
  });
  assert.equal(yearCand.kind, 'year');
  assert.deepEqual(yearCand.selectedIds, ['2026']);

  // Output scope includes colors only when non-empty and hides year when showYear is false
  const scopeText = inventoryOutputScope(
    { ...emptyInventoryFilter(), years: [{ id: '2026', label: '2026年' }], colors: [{ id: colorUuid1, label: '藏青' }, { id: colorUuid2, label: '酒红' }] },
    { warehouseLabels: ['杭州多立方总仓'] },
    true,
    true,
  );
  assert.ok(scopeText.includes('年份：2026年'));
  assert.ok(scopeText.includes('颜色：藏青、酒红'));
  const hiddenYearScope = inventoryOutputScope(
    { ...emptyInventoryFilter(), years: [{ id: '2026', label: '2026年' }] },
    { warehouseLabels: ['杭州多立方总仓'] },
    false,
    false,
  );
  assert.ok(!hiddenYearScope.includes('年份：') && !hiddenYearScope.includes('供应商：'));

  // Color summaries and fold keys
  const sampleProduct = {
    id: prodUuid, code: '3301', name: '测试款', categoryLabel: '外套', supplierLabel: '', seasonLabel: '冬',
    sizeGroup: { id: 'sg-1', label: '上装' }, sizes: [{ id: 's-1', label: 'M' }],
    sizeTotals: { 's-1': { knownQuantity: '15', completeness: 'complete', unknownCells: 0 } },
    total: { knownQuantity: '15', completeness: 'complete', unknownCells: 0 },
    colorFits: [
      {
        color: { id: colorUuid1, label: '黑色' }, fit: { id: 'f-1', label: 'A版' },
        rows: [{ warehouse: { id: 'w-1', label: '总仓' }, cells: { 's-1': { state: 'known', skuId: 'sku-1', quantity: '10' } }, total: { knownQuantity: '10', completeness: 'complete', unknownCells: 0 } }],
        sizeTotals: { 's-1': { knownQuantity: '10', completeness: 'complete', unknownCells: 0 } },
        total: { knownQuantity: '10', completeness: 'complete', unknownCells: 0 },
      },
      {
        color: { id: colorUuid1, label: '黑色' }, fit: { id: 'f-2', label: 'B版' },
        rows: [{ warehouse: { id: 'w-1', label: '总仓' }, cells: { 's-1': { state: 'known', skuId: 'sku-2', quantity: '5' } }, total: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 } }],
        sizeTotals: { 's-1': { knownQuantity: '5', completeness: 'complete', unknownCells: 0 } },
        total: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 },
      },
    ],
  } as unknown as InventoryProduct;

  assert.deepEqual(collectPageColorSummaries([sampleProduct]), [{ id: colorUuid1, label: '黑色', knownQuantity: '15' }]);
  assert.equal(collectAllColorFoldKeys([sampleProduct], false).size, 1);
  assert.equal(collectAllColorFoldKeys([sampleProduct], true).size, 2);
  assert.equal(
    filterColorsSignature({ ...emptyInventoryFilter(), colors: [{ id: colorUuid1, label: '黑色' }] }),
    filterColorsSignature(emptyInventoryFilter()),
  );
});

test('multi-select controls keep selected tags visible while typing and clear search term on selection', () => {
  const root = process.cwd();
  const pickerSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/ProductPicker.tsx'), 'utf8');
  assert.ok(!pickerSrc.includes('{!isSingle && !term && first && <div className="nj-product-tags">'), 'UiProductPicker must keep selected tags visible while typing');
  assert.ok(pickerSrc.includes('{!isSingle && first && <div className="nj-product-tags">'), 'UiProductPicker must render .nj-product-tags whenever items are selected');
  assert.ok(pickerSrc.includes("&& term.trim()) reset('')"), 'UiProductPicker multi-select pick must clear search term after successful selection');

  const filtersSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/filters.tsx'), 'utf8');
  const filtersCss = fs.readFileSync(path.join(root, 'apps/web/src/v2/ui/filters.css'), 'utf8');
  assert.ok(!filtersSrc.includes('retainInputValueWhileSelect: true'), 'UiFilterSelect must clear search input on select (retainInputValueWhileSelect: false)');
  assert.ok(filtersSrc.includes('retainInputValueWhileSelect: false'), 'UiFilterSelect must explicitly set retainInputValueWhileSelect: false');
  assert.ok(filtersSrc.includes('onInputValueChange='), 'UiFilterSelect with controlled inputValue must wire onInputValueChange so typing works');
  assert.ok(!filtersCss.includes('.nj-filter-control.is-typing .arco-select-tag'), 'UiFilterSelect must not hide selected tags while typing');

  const catSrc = fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/inventory/InventoryCategorySelectV2.tsx'), 'utf8');
  assert.ok(!catSrc.includes('{!search && !isFull && shownLabels.length > 0'), 'InventoryCategorySelectV2 must keep selected tags visible while typing');
  assert.ok(catSrc.includes('{!isFull && shownLabels.length > 0'), 'InventoryCategorySelectV2 must render .inv-cat-tags whenever categories are selected');

  const prodDrawerSrc = ['ProductWorkbenchDrawerV2.tsx', 'ProductWorkbenchSharedV2.tsx'].map(file =>
    fs.readFileSync(path.join(root, 'apps/web/src/v2/pages/products', file), 'utf8')).join('\n');
  assert.ok(!prodDrawerSrc.includes('retainInputValueWhileSelect: true'), 'ProductWorkbenchDrawerV2 multi-select must clear search input on select');
  assert.ok(prodDrawerSrc.includes("onInputValueChange={(_val, reason) => {"), 'ProductWorkbenchDrawerV2 must reset remote options in onInputValueChange on optionChecked');
});

test('only cutoff baseline entries are labeled as imported opening balances', async () => {
  const { unrecordedLedgerBalance: view } = await import('../src/inventory/ledger-balance-transition-view.ts');
  assert.equal(view('CUTOFF_BASELINE', 'CUTOFF_BASELINE').text, '历史期初导入');
  for (const kind of ['APPROVE', 'UNAPPROVE', 'HISTORY_REVISION']) {
    assert.deepEqual(view(kind, 'TRANSFER'), { text: '未记前后结存', title: '切账前或历史导入单据未逐笔记录前后结存' });
  }
});
