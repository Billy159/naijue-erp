import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { entityId } from '../../../packages/domain/src/values.ts';
import { bindCatalog, catalogAccess, clearCatalogBootstrapMemory, ensureCatalogBootstrap, getCatalogBootstrapSnapshot, searchCatalogProductsInMemory } from '../src/catalog/bootstrap-client.ts';
import { buildHotIndex, type BarcodeIndex } from '../src/catalog/hot-index.ts';
import { createCurrentFormHttpReader } from '../src/current-form/http-reader.ts';
import type { HttpQueryOptions } from '../src/transport/http-query.ts';
import { createDispatchReferenceHttpClient } from '../src/dispatch/api.ts';
import { DEFAULT_DISPATCH_FILTERS } from '../src/v2/pages/dispatch/model.ts';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const principal = { accountId: entityId('account', id(1)), staffId: entityId('staff', id(2)), role: 'ADMIN', loginName: 'test', hallId: null, authVersion: 1 };
const productId = id(3);
const payload = { accountId: principal.accountId,
  stamp: 'v1', unchanged: false, canSeeSupplyChain: false, categories: ['夹克'], seasons: [], suppliers: [], colors: [], fits: [],
  warehouses: [], products: [{ id: productId, name: '秋装', sizeGroupId: id(4), minimumPrice: '70.00', code: 'ABC', systemCode: 'Z', retailPrice: '89.00', categoryIdx: 0,
    seasonIdx: -1, supplierIdx: -1, colorIdxs: [], fitIdxs: [] }],
};
const groups = [{ id: id(4), name: '上装', sizes: [5, 6].map(n => ({ id: id(n), name: String(n), displayOrder: n })) }];
const data: BarcodeIndex = {
  skus: [5, 6].map(n => ({ id: id(n + 10), productId, sizeId: id(n), colorId: id(7), fitId: id(8), sizeName: String(n),
    usable: true, colorName: '黑', fitName: 'A', enabled: true, mainBarcode: '00' + n })),
  barcodes: [
    { barcode: '005', productId, skuId: id(15), enabled: true, kind: 'MAIN' },
    { barcode: 'old', productId, skuId: id(16), enabled: true, kind: 'LEGACY' },
  ],
};
const signal = new AbortController().signal;
const base = { origin: 'https://erp.invalid', basePath: '/api' };

test('hot index: exact enabled binding, complete SKU group, indexed search, fallback and identity fence', async t => {
  const calls: string[] = [];
  let conditions = 0;
  const http: HttpQueryOptions = { ...base, async fetch(input, init) {
    calls.push(input);
    const body = JSON.parse(String(init.body));
    if (input.endsWith('/size-groups/query')) return Response.json({ items: groups, total: 1, page: 1, pageSize: 100 });
    if (input.endsWith('/barcode/query')) return Response.json({ barcode: body.barcode, state: 'NOT_FOUND', sku: null, binding: null });
    if (body.ifNoneMatchStamp) {
      assert.equal(body.ifNoneMatchStamp, body.includeBarcodeIndex ? 'v1:barcodes' : 'v1');
      conditions++;
      return Response.json({ accountId: principal.accountId, unchanged: true, stamp: body.ifNoneMatchStamp });
    }
    return Response.json(body.includeBarcodeIndex ? { ...payload, stamp: 'v1:barcodes', barcodeIndex: data } : payload);
  } };
  bindCatalog(http, principal);
  t.after(() => clearCatalogBootstrapMemory(principal.accountId));
  const reader = createCurrentFormHttpReader(http);
  const scan = (barcode: string) => reader.readBarcode({ context: { kind: 'TRANSFER_DRAFT' }, barcode }, signal);
  assert.equal((await scan('005')).state, 'NOT_FOUND');
  await ensureCatalogBootstrap(http, principal.accountId);
  for (let n = 0; n < 100 && !catalogAccess(http)?.hot; n++) await delay(5);
  const snapshot = getCatalogBootstrapSnapshot(principal.accountId)!;
  assert.ok(snapshot.hot);
  await ensureCatalogBootstrap(http, principal.accountId);
  for (let n = 0; n < 100 && conditions < 2; n++) await delay(5);
  assert.equal(conditions, 2);
  const before = calls.length;
  assert.equal((await reader.readBarcode({ context: { kind: 'SALES_DRAFT' }, barcode: '005' }, signal)).state, 'FOUND');
  const page = await reader.readProducts({ context: { kind: 'TRANSFER' }, search: '005', page: 1, pageSize: 20 }, signal, true);
  assert.equal(page.items[0]?.id, productId);
  const found = await scan('005');
  assert.ok('product' in found);
  assert.equal(found.skus.length, 2);
  assert.equal(found.product.retailPrice, '89.00');
  assert.equal((await scan('old')).binding?.kind, 'CONFIRMED_OLD');
  for (const term of ['夹克', 'abc', '秋装', '005', 'old']) assert.equal(searchCatalogProductsInMemory(snapshot, term, 1).total, 1);
  assert.equal(calls.length, before);
  const start = performance.now();
  for (let i = 0; i < 10000; i++) assert.equal(snapshot.hot.scan('005')?.sku.id, id(15));
  t.diagnostic('mean lookup ms: ' + ((performance.now() - start) / 10000).toFixed(5));
  assert.equal((await scan('5')).state, 'NOT_FOUND');
  assert.equal(calls.length, before + 1);
  const binding = data.barcodes[0]!;
  for (const barcodes of [[binding, { ...binding, skuId: id(16) }], [{ ...binding, enabled: false }], [{ ...binding, productId: id(9) }]]) {
    assert.equal(buildHotIndex(snapshot, { ...data, barcodes }, groups).scan('005'), null);
  }
  assert.equal(buildHotIndex(snapshot, { ...data, skus: data.skus.map(row => ({ ...row, enabled: false })) }, groups).scan('005'), null);
  assert.equal(buildHotIndex(snapshot, data, [...groups, { ...groups[0]!, id: id(55) }]).scan('005')?.sku.sizeGroupId, id(4));
  assert.equal(found.product.minimumPrice, '70.00');
  assert.notEqual(await scan('005'), found);
  assert.equal(buildHotIndex(snapshot, { ...data, skus: data.skus.map(row => ({ ...row, usable: false })) }, groups).scan('005'), null);
  bindCatalog(http, { ...principal, role: 'SALESPERSON' });
  assert.equal((await scan('005')).state, 'NOT_FOUND');
  bindCatalog(http, { ...principal, accountId: entityId('account', id(10)) });
  assert.equal(getCatalogBootstrapSnapshot(principal.accountId), null);
  assert.equal(catalogAccess(http)?.hot, undefined);
});

test('late response after logout cannot reinstall a catalog', async () => {
  let resolve!: (r: Response) => void;
  const response = new Promise<Response>(done => { resolve = done; });
  const http = { ...base, fetch: () => response };
  bindCatalog(http, principal);
  const result = ensureCatalogBootstrap(http, principal.accountId);
  clearCatalogBootstrapMemory(principal.accountId);
  resolve(Response.json(payload));
  assert.equal(await result, null);
  assert.equal(getCatalogBootstrapSnapshot(principal.accountId), null);
});

test('combined dispatch list skips meta and drawer follows the data version', async () => {
  let version = 1, calls = 0;
  const client = createDispatchReferenceHttpClient({ ...base, async fetch(input) {
    calls++;
    assert.ok(!input.endsWith('/meta'));
    return Response.json({ dataVersion: version, meta: { canViewProfit: false } });
  } });
  const open = () => client.getAnalysisProduct(productId, DEFAULT_DISPATCH_FILTERS, signal);
  await client.queryAnalysisList(DEFAULT_DISPATCH_FILTERS, signal);
  await open(); await open();
  assert.equal(calls, 2);
  version++;
  await client.queryAnalysisList(DEFAULT_DISPATCH_FILTERS, signal);
  await open();
  assert.equal(calls, 4);
});

test('shared cookie account mismatch rejects normal, unchanged and indexed responses', async () => {
  for (const mode of ['normal','unchanged','indexed']) {
    const http: HttpQueryOptions = { ...base, async fetch(_, init) {
      const indexed = JSON.parse(String(init.body)).includeBarcodeIndex;
      if (mode === 'indexed' && !indexed) return Response.json(payload);
      return Response.json({ ...payload, accountId: id(99), unchanged: mode === 'unchanged', barcodeIndex: data });
    } };
    bindCatalog(http, principal);
    await ensureCatalogBootstrap(http, principal.accountId);
    for (let n=0; n<100 && catalogAccess(http); n++) await delay(5);
    assert.equal(catalogAccess(http), null);
    assert.equal(getCatalogBootstrapSnapshot(principal.accountId), null);
  }
});
test('purchase default re-reads authoritative price on every selection', async () => {
  const { createPurchaseHttpClient } = await import('../src/purchases/http-client.ts');
  let price = 10;
  const http = { ...base, fetch: async () => Response.json({ items: [{ productId, purchasePrice: String(price++) }] }) };
  bindCatalog(http, principal);
  const client = createPurchaseHttpClient(http);
  for (const expected of ['10','11']) assert.equal((await client.readProductDefaults([productId],signal)).items[0]?.purchasePrice,expected);
  clearCatalogBootstrapMemory(principal.accountId);
});

test('wholesale scan after undo never reuses the prior successful deal on lookup failure', async () => {
  const { createSalesSessionScanner } = await import('../src/v2/pages/sales/session-scanner.ts');
  const product = { id: productId, code: 'ABC', sizeGroupId: id(4), retailPrice: '89.00', minimumPrice: '70.00' };
  const hit = { state: 'FOUND', barcode: '005', product, skus: data.skus, sku: { ...data.skus[0], productCode: 'ABC' } };
  let attempts = 0, rows: { dealPrice: string }[] = [];
  const scanner = createSalesSessionScanner({
    scope: { active: true, signal }, canScan: () => true, revision: () => 0, nextRow: () => 1,
    catalogueContext: () => ({}), isOperationalSalesperson: () => false,
    draft: () => ({ rows, customer: { id: id(13), isHallDefaultCustomer: false }, orderDiscount: '' }),
    edit: (draft: { rows: typeof rows }) => { rows = draft.rows; return true; },
    reader: { readBarcode: async () => hit, async readProducts() {
      if (attempts++) throw Error('offline');
      return { items: [{ ...product, lastDealPrice: '77.00' }] };
    } },
  } as never, 'OUT');
  assert.ok(await scanner.scan('005')); assert.equal(rows[0]?.dealPrice, '77.00');
  rows = [];
  assert.ok(await scanner.scan('005')); assert.equal(rows[0]?.dealPrice, '');
});
