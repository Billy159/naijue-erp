import { parseCatalogueMaintenanceCommand } from '../../../packages/application/src/catalogue-maintenance-validation.ts';
import { qaCategories, qaId, qaProducts } from '../demo-replica/frontend/qa-reference-fixtures.mts';

export const syntheticCategoryTreePath = '/catalogue-settings-read/categories/query';
export const syntheticCategoryCommandPath = '/catalogue/categories/commands';
export const syntheticCategoryReceiptPath = /^\/catalogue\/categories\/receipts\/([A-Za-z0-9._:%-]{1,600})$/;

const response = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const reject = (status: number, code: string) => response({ error: { code, message: 'Offline synthetic category request rejected' } }, status);

/** Simulator for the offline preview only. State belongs to one injected transport. */
export function createSyntheticCategoryTransport() {
  const rows = new Map(qaCategories.map(row => [row.id, { id: row.id, parentId: row.parentId, name: row.name, displayOrder: row.displayOrder, version: 1 }]));
  const productCounts = new Map<string, number>();
  for (const product of qaProducts) productCounts.set(product.categoryId, (productCounts.get(product.categoryId) ?? 0) + 1);
  type Result = { operationId: string; kind: 'CATEGORY'; targetId: string; version: number };
  type Receipt = { requestKey: string; action: 'CREATE' | 'EDIT' | 'DELETE'; status: 'COMMITTED'; completedAt: string; result: Result };
  const receipts = new Map<string, { body: string; receipt: Receipt }>();
  let sequence = 980000;
  const nextId = () => qaId(++sequence);

  return {
    read(empty = false) {
      if (empty) return response({ total: 0, items: [] });
      const childCounts = new Map<string, number>();
      for (const row of rows.values()) if (row.parentId !== null) childCounts.set(row.parentId, (childCounts.get(row.parentId) ?? 0) + 1);
      return response({ total: rows.size, items: Array.from(rows.values(), row => ({
        ...row, code: null, productCount: productCounts.get(row.id) ?? 0, childCount: childCounts.get(row.id) ?? 0,
      })) });
    },
    command(init: RequestInit) {
      if (new Headers(init.headers).get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return reject(415, 'UNSUPPORTED_MEDIA_TYPE');
      let cmd: ReturnType<typeof parseCatalogueMaintenanceCommand>;
      try { cmd = parseCatalogueMaintenanceCommand('CATEGORY', JSON.parse(String(init.body))); }
      catch { return reject(400, 'INVALID_CATALOGUE_COMMAND'); }
      if (cmd.action !== 'CREATE' && cmd.action !== 'EDIT' && cmd.action !== 'DELETE') return reject(400, 'INVALID_CATALOGUE_COMMAND');
      const body = JSON.stringify(cmd), prior = receipts.get(cmd.requestKey);
      if (prior) return prior.body === body ? response(prior.receipt.result) : reject(409, 'IDEMPOTENCY_CONFLICT');
      const existing = cmd.action === 'CREATE' ? undefined : rows.get(cmd.id);
      if (cmd.action !== 'CREATE' && !existing) return reject(404, 'CATALOGUE_NOT_FOUND');
      if (existing && cmd.action !== 'CREATE' && cmd.expectedVersion !== existing.version) return reject(409, 'VERSION_CONFLICT');
      if (existing?.version === 2147483647) return reject(409, 'VERSION_STORAGE_OVERFLOW');
      if (cmd.action === 'DELETE') {
        if ((productCounts.get(cmd.id) ?? 0) || [...rows.values()].some(row => row.parentId === cmd.id)) return reject(409, 'CATALOGUE_IN_USE');
      } else {
        if (!('values' in cmd) || !('parentId' in cmd.values)) return reject(400, 'INVALID_CATALOGUE_COMMAND');
        const { name, parentId, displayOrder } = cmd.values, parent = parentId === null ? undefined : rows.get(parentId);
        if (parentId !== null && parentId === existing?.id) return reject(409, 'CATEGORY_CYCLE');
        if (parentId !== null && (!parent || parent.parentId !== null || existing && [...rows.values()].some(row => row.parentId === existing.id))) return reject(409, 'CATEGORY_DEPTH');
        if ([...rows.values()].some(row => row.id !== existing?.id && row.name === name && row.parentId === parentId)) return reject(409, 'CATALOGUE_NAME_CONFLICT');
        if (existing && existing.name === name && existing.parentId === parentId && existing.displayOrder === displayOrder) return reject(409, 'NO_CATALOGUE_CHANGE');
      }
      const targetId = existing?.id ?? nextId(), version = (existing?.version ?? 0) + 1;
      if (cmd.action === 'DELETE') rows.delete(targetId);
      else if ('values' in cmd && 'parentId' in cmd.values) rows.set(targetId, { id: targetId, ...cmd.values, version });
      const result = { operationId: nextId(), kind: 'CATEGORY' as const, targetId, version };
      receipts.set(cmd.requestKey, { body, receipt: { requestKey: cmd.requestKey, action: cmd.action, status: 'COMMITTED', completedAt: new Date().toISOString(), result } });
      return response(result);
    },
    receipt(encodedKey: string) {
      try {
        const settled = receipts.get(decodeURIComponent(encodedKey));
        if (settled) return response(settled.receipt);
      } catch { return reject(400, 'INVALID_HTTP_INPUT'); }
      return reject(404, 'RECEIPT_NOT_FOUND');
    },
  };
}
