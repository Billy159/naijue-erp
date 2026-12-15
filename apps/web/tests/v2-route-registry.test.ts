import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_HOME_ROUTE_KEY,
  canAccessRoute,
  canAccessRouteForRole,
  createDocumentRoutePrompts,
  findV2RouteByKey,
  formatDocumentSubRouteHash,
  isV2ManagedRoute,
  parseDocumentSubRouteHash,
  resolveDefaultV2Entry,
  resolveNavKeyForRoute,
  resolveV2Hash,
  resolveV2TargetUrl,
  type DocumentSubRouteState,
  type V2RouteDefinition,
} from '../src/v2/app/route-registry-core.ts';

function makeDocEntry(key: string, label: string): V2RouteDefinition<DocumentSubRouteState, string> {
  return {
    key,
    label,
    defaultHash: `#${key}`,
    matchPath: p => p === key || p.startsWith(`${key}/`),
    parseHash: rawHash => parseDocumentSubRouteHash(key, rawHash),
    formatHash: state => formatDocumentSubRouteHash(key, state),
    canAccess: subject => canAccessRoute(key, subject),
    prompts: createDocumentRoutePrompts(label),
    component: `Page:${key}`,
  };
}

const MULTI_MODULE_REGISTRY = [
  makeDocEntry('transfer', '调拨单'),
  makeDocEntry('purchase', '进货单'),
  makeDocEntry('sales', '销货单'),
] as const;

test('createDocumentRoutePrompts preserves transfer copy and generates module-specific prompts', () => {
  const transfer = createDocumentRoutePrompts('调拨单');
  assert.equal(transfer.leaveTitle, '这张调拨单还没保存');
  assert.equal(transfer.leaveBody, '刚才改的内容还没存，直接离开会丢失，要继续吗？');
  assert.equal(transfer.passwordTitle, '修改密码前先确认');
  assert.equal(
    transfer.passwordBody,
    '当前调拨单还有未保存的内容，将先关闭当前编辑页并打开修改密码窗口，刚才改的内容会丢失，要继续吗？',
  );
  assert.equal(transfer.logoutTitle, '退出登录前先确认');
  assert.equal(transfer.logoutBody, '当前调拨单还有未保存的内容，退出后会丢失，要继续退出吗？');
  assert.equal(transfer.forbiddenMessage, '当前账号无权查看调拨单。');

  const purchase = createDocumentRoutePrompts('进货单');
  assert.equal(purchase.leaveTitle, '这张进货单还没保存');
  assert.equal(purchase.forbiddenMessage, '当前账号无权查看进货单。');
});

test('parseDocumentSubRouteHash and formatDocumentSubRouteHash handle list, create, view, encoding, and malformed URIs', () => {
  assert.deepEqual(parseDocumentSubRouteHash('transfer', '#transfer'), { mode: 'list' });
  assert.deepEqual(parseDocumentSubRouteHash('transfer', '#transfer?page=2'), { mode: 'list' });
  assert.deepEqual(parseDocumentSubRouteHash('transfer', '#transfer/new'), { mode: 'create' });
  assert.deepEqual(parseDocumentSubRouteHash('purchase', '#purchase/new?from=quick'), { mode: 'create' });
  assert.deepEqual(parseDocumentSubRouteHash('sales', '#sales/view/SO-2026-001'), { mode: 'view', id: 'SO-2026-001' });
  assert.deepEqual(
    parseDocumentSubRouteHash('sales', '#sales/view/doc%20%2F%201'),
    { mode: 'view', id: 'doc / 1' },
  );
  // Malformed percent-encoding and empty id fall back cleanly to list
  assert.deepEqual(parseDocumentSubRouteHash('transfer', '#transfer/view/%E0%A4%A'), { mode: 'list' });
  assert.deepEqual(parseDocumentSubRouteHash('transfer', '#transfer/view/'), { mode: 'list' });

  assert.equal(formatDocumentSubRouteHash('transfer', { mode: 'list' }), '#transfer');
  assert.equal(formatDocumentSubRouteHash('purchase', { mode: 'create' }), '#purchase/new');
  assert.equal(
    formatDocumentSubRouteHash('sales', { mode: 'view', id: 'doc / 1' }),
    '#sales/view/doc%20%2F%201',
  );
});

test('resolveV2Hash dispatches registered modules, defaults empty hash, and falls back to legacy URL for unregistered routes', () => {
  const emptyRes = resolveV2Hash('', MULTI_MODULE_REGISTRY);
  assert.equal(emptyRes.kind, 'v2');
  assert.equal(emptyRes.entry.key, 'transfer');
  assert.deepEqual(emptyRes.routeState, { mode: 'list' });
  assert.equal(emptyRes.canonicalHash, '#transfer');

  const transferView = resolveV2Hash('#transfer/view/id-42', MULTI_MODULE_REGISTRY);
  assert.equal(transferView.kind, 'v2');
  assert.equal(transferView.entry.key, 'transfer');
  assert.deepEqual(transferView.routeState, { mode: 'view', id: 'id-42' });

  const purchaseNew = resolveV2Hash('#purchase/new', MULTI_MODULE_REGISTRY);
  assert.equal(purchaseNew.kind, 'v2');
  assert.equal(purchaseNew.entry.key, 'purchase');
  assert.deepEqual(purchaseNew.routeState, { mode: 'create' });
  assert.equal(purchaseNew.canonicalHash, '#purchase/new');

  const salesList = resolveV2Hash('#/sales?status=DRAFT', MULTI_MODULE_REGISTRY);
  assert.equal(salesList.kind, 'v2');
  assert.equal(salesList.entry.key, 'sales');
  assert.deepEqual(salesList.routeState, { mode: 'list' });

  // Unregistered route keeps query string when redirecting to legacy /#
  const legacyFinance = resolveV2Hash('#finance/bookkeeping?page=2', MULTI_MODULE_REGISTRY);
  assert.deepEqual(legacyFinance, {
    kind: 'legacy',
    legacyRoute: 'finance/bookkeeping?page=2',
    legacyUrl: '/#finance/bookkeeping?page=2',
  });

  // Prefix collision must NOT hijack unrelated routes
  const prefixCollision = resolveV2Hash('#transfer-report', MULTI_MODULE_REGISTRY);
  assert.deepEqual(prefixCollision, {
    kind: 'legacy',
    legacyRoute: 'transfer-report',
    legacyUrl: '/#transfer-report',
  });

  // Empty registry fallback
  assert.deepEqual(resolveV2Hash('', []), {
    kind: 'legacy',
    legacyRoute: '',
    legacyUrl: '/',
  });

  assert.equal(findV2RouteByKey(MULTI_MODULE_REGISTRY, 'sales')?.label, '销货单');
  assert.equal(findV2RouteByKey(MULTI_MODULE_REGISTRY, 'inventory'), undefined);
});

test('canAccessRoute enforces role permissions consistently across transfer, purchase, sales, and multi-role accounts', () => {
  assert.equal(canAccessRouteForRole('transfer', 'ADMIN'), true);
  assert.equal(canAccessRouteForRole('purchase', 'ADMIN'), true);
  assert.equal(canAccessRouteForRole('sales', 'ADMIN'), true);
  assert.equal(canAccessRouteForRole('stocktake', 'ADMIN'), false);

  assert.equal(canAccessRouteForRole('transfer', 'WAREHOUSE'), true);
  assert.equal(canAccessRouteForRole('purchase', 'WAREHOUSE'), true);
  assert.equal(canAccessRouteForRole('finance/bookkeeping', 'WAREHOUSE'), false);

  assert.equal(canAccessRouteForRole('transfer', 'SALESPERSON'), true);
  assert.equal(canAccessRouteForRole('sales', 'SALESPERSON'), true);
  assert.equal(canAccessRouteForRole('purchase', 'SALESPERSON'), false);
  assert.equal(canAccessRouteForRole('purchase/new', 'SALESPERSON'), false);
  assert.equal(canAccessRouteForRole('settings/stores', 'SALESPERSON'), false);

  assert.equal(canAccessRouteForRole('sales', 'FINANCE'), true);
  assert.equal(canAccessRouteForRole('sales/view/abc', 'FINANCE'), true);
  assert.equal(canAccessRouteForRole('finance/bookkeeping', 'FINANCE'), true);
  assert.equal(canAccessRouteForRole('transfer', 'FINANCE'), false);
  assert.equal(canAccessRouteForRole('purchase', 'FINANCE'), false);

  assert.equal(canAccessRoute('transfer', { role: 'FINANCE', roles: ['FINANCE', 'WAREHOUSE'] }), true);
  assert.equal(canAccessRoute('finance/profit', { role: 'FINANCE', roles: ['FINANCE', 'WAREHOUSE'] }), true);
  assert.equal(canAccessRoute('transfer', { role: 'FINANCE', roles: ['FINANCE'] }), false);
});

test('V2App delegates module routing and unsaved copy to registry without hardcoded transfer prompts', () => {
  const v2AppSrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/V2App.tsx'), 'utf8');
  const registrySrc = fs.readFileSync(path.join(process.cwd(), 'apps/web/src/v2/app/registry.ts'), 'utf8');

  assert.ok(!v2AppSrc.includes('这张调拨单还没保存'), 'V2App must not hardcode transfer leave title');
  assert.ok(!v2AppSrc.includes('当前调拨单还有未保存的内容'), 'V2App must not hardcode transfer unsaved body');
  assert.ok(!v2AppSrc.includes("from '../pages/transfer/"), 'V2App must not import TransferPageV2 directly');
  assert.ok(v2AppSrc.includes('V2_ROUTE_REGISTRY'), 'V2App must read V2_ROUTE_REGISTRY');
  assert.ok(registrySrc.includes("key: 'transfer'"), 'registry.ts must register transfer');
});

test('bidirectional routing: default home is inventory, migrated modules route to /v2/, and legacy modules stay on /', () => {
  assert.equal(DEFAULT_HOME_ROUTE_KEY, 'inventory');
  assert.equal(isV2ManagedRoute(''), true);
  assert.equal(resolveV2TargetUrl(''), '/v2/#inventory');
  assert.equal(resolveV2TargetUrl('#'), '/v2/#inventory');

  for (const migrated of [
    '#inventory',
    '#inventory?productId=p1&productLabel=A01',
    '#transfer',
    '#transfer/new',
    '#transfer/view/t-1',
    '#purchase',
    '#purchase/edit/p-1',
    '#sales',
    '#sales/edit/s-1',
    '#sales/view/s-2',
    '#replenish',
    '#replenish/new',
    '#replenish/view/r-1',
    '#settings/stores',
    '#settings/warehouses',
    '#settings/parties',
    '#customers',
    '#suppliers',
    '#settings/staff',
    '#settings/accounts',
    '#settings/payments',
    '#settings/fundAccounts',
    '#settings/finance-categories',
  ]) {
    assert.equal(isV2ManagedRoute(migrated), true, `${migrated} should route to V2`);
    assert.ok(resolveV2TargetUrl(migrated).startsWith('/v2/#'), `${migrated} target URL must start with /v2/#`);
  }

  for (const legacy of [
    '#products',
    '#products/view/p-1',
    '#label-printing',
    '#product-categories',
    '#product-settings',
    '#barcode-schemes',
    '#dispatch-reference',
    '#sales-performance',
    '#finance/bookkeeping',
    '#finance/profit',
    '#finance/reconciliation',
    '#finance/accounts',
  ]) {
    assert.equal(isV2ManagedRoute(legacy), false, `${legacy} should remain on legacy host with V2 sidebar`);
  }

  // Legacy settings aliases canonicalize cleanly into V2 settings tabs
  assert.equal(resolveV2TargetUrl('#customers'), '/v2/#settings/parties');
  assert.equal(resolveV2TargetUrl('#suppliers'), '/v2/#settings/parties?tab=SUPPLIER');
  assert.equal(resolveV2TargetUrl('#settings/warehouses'), '/v2/#settings/stores?tab=warehouses');
  assert.equal(resolveV2TargetUrl('#settings/accounts'), '/v2/#settings/staff');
  assert.equal(resolveV2TargetUrl('#settings/fundAccounts'), '/v2/#settings/payments?tab=accounts');

  // Legacy edit links resolve to view mode in V2 document sub-route parser
  assert.deepEqual(parseDocumentSubRouteHash('sales', '#sales/edit/SO-99'), { mode: 'view', id: 'SO-99' });
  assert.deepEqual(parseDocumentSubRouteHash('transfer', '#transfer/edit/TR-99'), { mode: 'view', id: 'TR-99' });

  // Default V2 entry prefers inventory for all roles
  const withInventory = [...MULTI_MODULE_REGISTRY, makeDocEntry('inventory', '库存状况表')] as const;
  for (const role of ['ADMIN', 'WAREHOUSE', 'FINANCE', 'SALESPERSON']) {
    assert.equal(resolveDefaultV2Entry(withInventory, { role })?.key, 'inventory');
  }

  // Nav key normalization
  assert.equal(resolveNavKeyForRoute('products/view/123'), 'products');
  assert.equal(resolveNavKeyForRoute('replenish/new'), 'replenish');
  assert.equal(resolveNavKeyForRoute('finance/bookkeeping/expenses'), 'finance/bookkeeping');
  assert.equal(resolveNavKeyForRoute('customers'), 'settings/parties');
  assert.equal(resolveNavKeyForRoute('settings/accounts'), 'settings/staff');
});

test('SALESPERSON route whitelist hides all product-management & label routes while multi-role unions expand cleanly', () => {
  for (const allowed of ['inventory', 'transfer', 'transfer/new', 'transfer/view/1', 'replenish', 'replenish/new', 'sales', 'sales/new', 'sales/view/1']) {
    assert.equal(canAccessRouteForRole(allowed, 'SALESPERSON'), true, `SALESPERSON should access ${allowed}`);
  }
  for (const blocked of [
    'products',
    'products/view/1',
    'label-printing',
    'product-categories',
    'product-settings',
    'barcode-schemes',
    'dispatch-reference',
    'purchase',
    'purchase/new',
    'stocktake',
    'sales-performance',
    'finance/bookkeeping',
    'settings/stores',
    'settings/parties',
  ]) {
    assert.equal(canAccessRouteForRole(blocked, 'SALESPERSON'), false, `SALESPERSON must NOT access ${blocked}`);
  }

  // Multi-role account (SALESPERSON + WAREHOUSE) inherits WAREHOUSE routes
  assert.equal(canAccessRoute('products', { role: 'WAREHOUSE', roles: ['SALESPERSON', 'WAREHOUSE'] }), true);
  assert.equal(canAccessRoute('label-printing', { role: 'WAREHOUSE', roles: ['SALESPERSON', 'WAREHOUSE'] }), true);
  assert.equal(canAccessRoute('purchase', { role: 'WAREHOUSE', roles: ['SALESPERSON', 'WAREHOUSE'] }), true);
  assert.equal(canAccessRoute('finance/profit', { role: 'WAREHOUSE', roles: ['SALESPERSON', 'WAREHOUSE'] }), false);
});

test('global brand rename replaces all user-visible 奈爵/奈/杰卫亚 copy with 杰威亚服饰/杰 while keeping legacy compatibility', () => {
  const root = process.cwd();
  const checkedFiles = [
    'apps/web/src/app/runtime.html',
    'apps/web/build-production-host.mjs',
    'apps/web/src/v2/app/V2App.tsx',
    'apps/web/src/v2/app/navigation-config.tsx',
    'apps/web/src/v2/bootstrap.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishMobileV2.tsx',
    'apps/web/src/v2/pages/replenish/ReplenishModalsV2.tsx',
    'apps/web/src/app/runtime/common/brand.tsx',
    'apps/web/src/app/runtime/common/loading-states.tsx',
    'apps/web/src/app/runtime/documents/replenishment-mobile-public.tsx',
    'apps/web/src/app/runtime/labels/page.tsx',
    'apps/web/src/components/document-output-contracts.ts',
    'apps/web/src/components/local-print-bridge.ts',
    'apps/web/src/inventory/output-adapter.ts',
    'apps/web/src/replenishment/print-a4.ts',
  ];
  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(src, /奈爵|杰卫亚|%E5%A5%88/, `${rel} must not contain user-visible 奈爵, 杰卫亚, or %E5%A5%88 favicon`);
  }

  const runtimeHtml = fs.readFileSync(path.join(root, 'apps/web/src/app/runtime.html'), 'utf8');
  assert.ok(runtimeHtml.includes('<title>杰威亚服饰 ERP</title>'));
  assert.ok(runtimeHtml.includes('%E6%9D%B0'), 'runtime.html favicon must encode 杰');

  const buildHost = fs.readFileSync(path.join(root, 'apps/web/build-production-host.mjs'), 'utf8');
  assert.ok(buildHost.includes('<title>杰威亚服饰 ERP</title>'));
  assert.ok(buildHost.includes('<title>杰威亚服饰 · 商品拍照上传</title>'));
  assert.ok(buildHost.includes('naijue-erp-production-configuration'), 'Keep production config script ID compatible');
  assert.ok(buildHost.includes('naijue-erp-v2-configuration'), 'Keep v2 config script ID compatible');

  const slipPrint = fs.readFileSync(path.join(root, 'apps/web/src/components/slip-print.ts'), 'utf8');
  assert.ok(slipPrint.includes("replaceAll('奈爵服饰', '杰威亚服饰')"), 'Keep legacy localStorage slip title migration from 奈爵服饰');
  assert.ok(slipPrint.includes("replaceAll('杰卫亚服饰', '杰威亚服饰')"), 'Keep localStorage slip title migration from 杰卫亚服饰');

  const localBridge = fs.readFileSync(path.join(root, 'apps/web/src/components/local-print-bridge.ts'), 'utf8');
  assert.ok(localBridge.includes('杰威亚本机打印小助手-Windows一键安装.bat'));
  assert.ok(localBridge.includes('NaijuePrintHelper'), 'Keep Windows/macOS local print helper daemon directory compatible');
});

test('legacy route stylesheet manager keeps v2-shell-bridge.css always active and last in cascade order', async () => {
  const { finalStyleOrder, replicaCommonStyles } = await import('../src/app/style-manifest.ts');
  assert.equal(
    finalStyleOrder[finalStyleOrder.length - 1],
    'v2-shell-bridge.css',
    'v2-shell-bridge.css must be last in finalStyleOrder so it wins over page styles',
  );
  assert.ok(
    replicaCommonStyles.includes('v2-shell-bridge.css'),
    'v2-shell-bridge.css must be loaded in replicaCommonStyles on initial boot',
  );
  const runtimeStylesSrc = fs.readFileSync(
    path.join(process.cwd(), 'apps/web/src/app/runtime-styles.ts'),
    'utf8',
  );
  assert.match(
    runtimeStylesSrc,
    /function routeSheets[\s\S]*?'v2-shell-bridge\.css'/,
    'routeSheets() must keep v2-shell-bridge.css active on every legacy route',
  );
});
