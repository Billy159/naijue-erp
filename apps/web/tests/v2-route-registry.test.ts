import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  canAccessRoute,
  canAccessRouteForRole,
  createDocumentRoutePrompts,
  findV2RouteByKey,
  formatDocumentSubRouteHash,
  parseDocumentSubRouteHash,
  resolveV2Hash,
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
