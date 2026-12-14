import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { defaultDisplaySettings, emptyInventoryFilter, type InventoryParameters } from '../src/inventory/contracts.ts';
import { createIndependentInventoryTotal, type IndependentTotalState } from '../src/inventory/independent-total.ts';
import type { InventoryLedgerEntry } from '../src/inventory/ledger-contracts.ts';
import { ReadContext } from '../src/loading/read-scope.ts';
import {
  canViewProductSupplier,
  inventoryFilterWithoutSupplier,
  inventoryParametersWithoutSupplier,
} from '../src/products/product-supplier-visibility.ts';
import { canAccessRoute, resolveV2Hash, type V2RouteDefinition } from '../src/v2/app/route-registry-core.ts';
import {
  buildCategoryFilterChoices,
  canOpenLedgerSource,
  effectiveInventoryDisplaySettings,
  formatInventoryRouteHash,
  mergeInventoryDisplaySettingsUpdate,
  normalizeFilterSelectionIds,
  parseInventoryRouteHash,
  readInventoryDisplayPreferences,
  readLastInventoryQuerySnapshot,
  saveInventoryDisplayPreferences,
  saveLastInventoryQuerySnapshot,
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
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  globalThis.localStorage = makeMemoryStorage();
  globalThis.sessionStorage = makeMemoryStorage();
  try {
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
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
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
  const routes = { sales: true, transfers: true };
  const makeEntry = (kind: string, sourceNumber: string | null = 'DOC-001', nullableId = false): InventoryLedgerEntry => {
    const source =
      kind === 'HISTORY_REVISION' ? { kind: 'HISTORY_REVISION', documentKind: 'SALES', salesId: 's-1' }
      : kind === 'SALES' ? { kind: 'SALES', salesId: nullableId ? null : 's-1', salesLineId: 'sl-1', endpoint: 'SALES_WAREHOUSE' }
      : kind === 'TRANSFER' ? { kind: 'TRANSFER', transferId: nullableId ? null : 't-1', transferLineId: 'tl-1', endpoint: 'FROM' }
      : kind === 'PURCHASE' ? { kind: 'PURCHASE', purchaseId: nullableId ? null : 'p-1', purchaseLineId: 'pl-1', endpoint: 'PURCHASE_WAREHOUSE' }
      : { kind };
    return { id: 'l-1', source, display: { sourceNumber } } as unknown as InventoryLedgerEntry;
  };

  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'SALESPERSON' }, routes), true);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'ADMIN' }, routes), true);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'FINANCE' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('SALES'), { role: 'SALESPERSON' }, routes), true);
  assert.equal(canOpenLedgerSource(makeEntry('SALES'), { role: 'FINANCE' }, routes), true);
  assert.equal(canOpenLedgerSource(makeEntry('HISTORY_REVISION'), { role: 'ADMIN' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('CUTOFF_BASELINE'), { role: 'ADMIN' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('STOCKTAKE'), { role: 'ADMIN' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER', null), { role: 'ADMIN' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER', 'TR-1', true), { role: 'ADMIN' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('SALES', 'SO-1', true), { role: 'ADMIN' }, routes), false);

  // PURCHASE only allowed for ADMIN / WAREHOUSE
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'ADMIN' }, routes), true);
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'WAREHOUSE' }, routes), true);
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'SALESPERSON' }, routes), false);
  assert.equal(canOpenLedgerSource(makeEntry('PURCHASE'), { role: 'FINANCE' }, routes), false);

  // Respects disabled feature flags
  assert.equal(canOpenLedgerSource(makeEntry('SALES'), { role: 'ADMIN' }, { sales: false, transfers: true }), false);
  assert.equal(canOpenLedgerSource(makeEntry('TRANSFER'), { role: 'ADMIN' }, { sales: true, transfers: false }), false);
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
});
