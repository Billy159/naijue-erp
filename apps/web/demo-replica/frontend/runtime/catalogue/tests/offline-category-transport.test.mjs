import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplicaPreviewTransport } from '../../../runtime-preview-transport.ts';
import { qaCategories, qaProducts } from '../../../qa-reference-fixtures.mts';
import { createCatalogueMaintenanceHttpClient } from '../../../../../src/product-settings/catalogue-maintenance-http-client.ts';

test('offline catalogue preview applies category-only commands to its own finite records', async () => {
  const preview = createReplicaPreviewTransport();
  assert.deepEqual(preview.maintenance, { categories: true, products: true });
  const { http } = preview;
  const signal = new AbortController().signal;
  const client = createCatalogueMaintenanceHttpClient(http, 'CATEGORY');
  const request = (suffix, body) => http.fetch(http.origin + http.basePath + suffix, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const treePath = '/catalogue-settings-read/categories/query';
  const tree = async () => (await request(treePath, {})).json();
  const original = await tree();
  assert.equal(original.total, qaCategories.length);
  assert.equal(original.items.reduce((sum, row) => sum + row.productCount, 0), qaProducts.length);
  for (const row of original.items) assert.equal(row.productCount, qaProducts.filter(product => product.categoryId === row.id).length);
  const root = original.items.find(row => row.parentId === null);
  const create = { action: 'CREATE', requestKey: 'offline-category-create', values: { name: '离线测试子分类', parentId: root.id, displayOrder: 123 } };
  const created = await client.execute(create, signal);
  assert.deepEqual(await client.execute(create, signal), created);
  assert.deepEqual((await client.receipt(create, signal)).result, created);
  await assert.rejects(client.execute({ ...create, values: { ...create.values, name: '不应保存' } }, signal), { code: 'IDEMPOTENCY_CONFLICT' });
  const saved = (await tree()).items.find(row => row.id === created.targetId);
  assert.equal(saved.version, 1);
  assert.equal(saved.parentId, root.id);
  assert.equal(saved.productCount, 0);
  const edited = await client.execute({ action: 'EDIT', requestKey: 'offline-category-edit', id: saved.id, expectedVersion: 1, values: { ...create.values, name: '离线已改名' } }, signal);
  assert.equal((await tree()).items.find(row => row.id === edited.targetId).name, '离线已改名');
  const remove = { action: 'DELETE', requestKey: 'offline-category-delete', id: saved.id, expectedVersion: 2 };
  await assert.rejects(client.execute({ ...remove, expectedVersion: 1 }, signal), { code: 'VERSION_CONFLICT' });
  await assert.rejects(client.execute({ ...remove, id: original.items.find(row => row.productCount > 0).id, expectedVersion: 1 }, signal), { code: 'CATALOGUE_IN_USE' });
  await client.execute(remove, signal);
  assert.deepEqual(await tree(), original);
  const independent = createReplicaPreviewTransport();
  await assert.rejects(createCatalogueMaintenanceHttpClient(independent.http, 'CATEGORY').receipt(create, signal), { code: 'RECEIPT_NOT_FOUND' });
  await request('/auth/logout', {});
  await assert.rejects(client.execute(create, signal), { code: 'UNAUTHENTICATED' });
  await assert.rejects(http.fetch('https://unrelated.invalid/api' + treePath, {method:'POST',credentials:'same-origin',body:'{}'}), /Closed synthetic preview origin/);
});
