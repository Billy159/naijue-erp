import test from 'node:test';
import assert from 'node:assert/strict';
import { entityId } from '../../../../packages/domain/src/index.ts';
import type { CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentTransferWarehouse } from '../../../../packages/application/src/current-form-ports.ts';
import { ReadContext } from '../loading/index.ts';
import { HttpQueryError } from '../transport/index.ts';
import { TransferProposalSession, transferProposalRowKey, type TransferProposalReader } from './transfer-proposal.ts';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const warehouse = (n: number): CurrentTransferWarehouse => ({ id: entityId('warehouse', uuid(n)), name: `TEST warehouse ${n}`, hallId: entityId('hall', uuid(90)), hallName: 'TEST hall', enabled: true, hallEnabled: true, hasNonzeroInventory: false });
const product: CurrentFormProduct = { id: entityId('product', uuid(3)), code: 'TEST', name: 'TEST product', sizeGroupId: entityId('sizeGroup', uuid(8)), retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };
const sku: CurrentFormSku = { id: entityId('sku', uuid(4)), skuCode: 'TEST-SKU', productId: product.id, productCode: product.code, productName: product.name, colorId: entityId('color', uuid(5)), colorName: 'TEST red', fitId: entityId('fit', uuid(6)), fitName: 'TEST fit', sizeId: entityId('size', uuid(7)), sizeName: '165/S', sizeGroupId: entityId('sizeGroup', uuid(8)), barcodeAvailability: 'UNAVAILABLE' };
const page = <T>(items: readonly T[], n = 1, total = BigInt(items.length)): CurrentFormPage<T> => ({ page: n, pageSize: 20, exactTotal: total, items });
function setup(overrides: Partial<TransferProposalReader> = {}) {
  const context = new ReadContext({ accountId: uuid(99), sessionRevision: 'test', permissionRevision: 'test' });
  const scope = context.createScope('test');
  const calls: string[] = [];
  const reader: TransferProposalReader = {
    async readTransferWarehouses(query) { calls.push(query.direction); return page([warehouse(1), warehouse(2)]); },
    async readProducts() { calls.push('product'); return page([product]); },
    async readProductSkus(query) { calls.push('sku'); assert.equal(query.productId, product.id); return page([sku]); }, ...overrides,
  };
  return { session: new TransferProposalSession(scope, reader), context, scope, calls };
}
async function fill(session: TransferProposalSession) {
  session.setHeader({ businessDate: '2026-10-21', note: 'SYNTHETIC' });
  await session.openPicker('FROM'); await session.select(uuid(1));
  await session.openPicker('TO'); await session.select(uuid(2));
  await session.openPicker('PRODUCT'); await session.select(product.id); await session.select(sku.id);
}
test('transfer proposal enforces candidate-bound selection, same-warehouse, bigint/date bounds, reset/cancel and forbidden disposal', async () => {
  const { session, calls } = setup();
  assert.deepEqual(calls, []);
  await fill(session);
  const proposal = session.saveProposal(null)!;
  assert.equal(proposal.lines[0]!.quantity, '1');
  assert.deepEqual(calls, ['FROM', 'TO', 'product', 'sku']);
  for (const value of ['', '0', '-1', '1.5', '01', '9223372036854775808']) {
    session.setQuantity(sku.id, value);
    assert.equal(session.saveProposal(null), null);
  }
  session.setQuantity(sku.id, '9223372036854775807');
  assert.ok(session.saveProposal(null));
  session.setHeader({ businessDate: '2026-02-30' });
  assert.equal(session.saveProposal(null), null);
  assert.equal(session.reset(), false);
  assert.equal(session.reset(true), true);
  await session.openPicker('FROM');
  assert.equal(await session.select(uuid(555)), false);
  await session.select(uuid(1));
  await session.openPicker('TO');
  assert.equal(await session.select(uuid(1)), false);
  assert.equal(session.cancel(true), true);
  assert.equal(session.setHeader({ note: 'resurrection' }), false);
  const forbidden = setup({ async readProducts() { throw new HttpQueryError('forbidden', 'FORBIDDEN'); } });
  await forbidden.session.openPicker('PRODUCT');
  assert.equal(forbidden.scope.active, false);
  assert.equal(forbidden.session.getSnapshot().disposed, true);
});
const matrixGroup = { id: sku.sizeGroupId, name: 'TEST group', sizes: [{ id: sku.sizeId, name: sku.sizeName, displayOrder: 1 }] };
const matrixM: CurrentFormSku = { ...sku, id: entityId('sku', uuid(204)), skuCode: 'TEST-M', sizeId: entityId('size', uuid(207)), sizeName: '170/M' };
const matrixSM = { ...matrixGroup, sizes: [...matrixGroup.sizes, { id: matrixM.sizeId, name: matrixM.sizeName, displayOrder: 2 }] };
const savedLabels = { productCode: 'OLD', productName: 'old product', colorName: 'old red', fitName: 'old fit', sizeName: 'old size', barcode: null };
test('scanned SKU matrix edits, reopened existing line, and F06 matrix cell + barcode atomic merge', async () => {
  const { session } = setup({ async readBarcode(query) { return { state: 'FOUND', barcode: query.barcode, binding: { id: uuid(89), kind: 'MAIN' }, sku }; } });
  session.setHeader({ businessDate: '2026-10-28' });
  await session.openPicker('FROM'); await session.select(uuid(1));
  await session.openPicker('TO'); await session.select(uuid(2));
  const scanner = session.createScanner();
  assert.equal(await scanner.scan('TEST-BARCODE'), true);
  const key = transferProposalRowKey(sku);
  assert.equal(session.setMatrixSizeQuantity(key, matrixGroup, sku.sizeId, '8'), true);
  assert.equal(session.saveProposal(null)!.lines[0]!.quantity, '8');
  assert.equal(await scanner.scan('TEST-BARCODE'), true);
  assert.equal(session.getSnapshot().draft.lines[0]!.quantity, '9');
  for (const raw of ['', '0', '01', '1.5', '9223372036854775808', '9223372036854775807']) {
    assert.equal(session.setMatrixSizeQuantity(key, matrixGroup, sku.sizeId, raw), true);
    assert.equal(!!session.saveProposal(null), raw === '9223372036854775807');
    assert.equal(await scanner.scan('TEST-BARCODE'), false);
  }
  scanner.dispose(); session.cancel(true);
  const h = setup({ async readBarcode(query) { return { state: 'FOUND', barcode: query.barcode, binding: { id: uuid(89), kind: 'MAIN' }, sku: matrixM }; }, async readSizeGroups() { return { page: 1, pageSize: 100, total: 1, items: [matrixSM] }; } });
  assert.equal(h.session.initializeFromSaved({ businessDate: '2026-10-28', note: 'retained', from: warehouse(1), to: warehouse(2), lines: [{ sku, product, quantity: '1', existingLineId: uuid(85), sourceSnapshot: savedLabels }] }), true);
  const s2 = h.session.createScanner();
  const cell = JSON.stringify([key, matrixM.sizeId]);
  assert.equal(h.session.setMatrixSizeQuantity(key, matrixSM, matrixM.sizeId, '5'), true);
  assert.equal(await s2.scan('TEST-M'), true);
  const after = h.session.getSnapshot();
  assert.equal(after.draft.lines.find(r => r.sku?.id === matrixM.id)!.quantity, '6');
  assert.equal(Object.hasOwn(after.matrixQuantities, cell), false);
  const cmd = h.session.saveProposal(uuid(70))!;
  assert.equal(cmd.lines.find(r => 'skuId' in r && r.skuId === matrixM.id)!.quantity, '6');
  s2.dispose(); h.context.clear();
});
test('transfer can scan and select products with zero or one warehouse, but cannot save before both', async () => {
  const requested: unknown[] = [];
  const { session } = setup({ async readBarcode(query) { requested.push(query.context); return { state: 'FOUND', barcode: query.barcode, binding: { id: uuid(89), kind: 'MAIN' }, sku }; } });
  await session.openPicker('PRODUCT');
  assert.ok(await session.select(product.id));
  assert.ok(await session.select(sku.id));
  assert.ok(await session.createScanner().scan('000123'));
  assert.equal(session.saveProposal(null), null);
  assert.match(session.getSnapshot().errors.join(' '), /调出仓库和调入仓库/);
  await session.openPicker('FROM'); await session.select(uuid(1));
  assert.ok(await session.createScanner().scan('000123'));
  assert.equal(session.saveProposal(null), null);
  assert.match(session.getSnapshot().errors.join(' '), /请选择调入仓库/);
  await session.openPicker('TO'); await session.select(uuid(2));
  assert.ok(await session.createScanner().scan('000123'));
  assert.equal(session.saveProposal(null)?.lines[0]?.quantity, '4');
  assert.deepEqual(requested, [{ kind: 'TRANSFER_DRAFT' }, { kind: 'TRANSFER_DRAFT' }, { kind: 'TRANSFER', fromWarehouseId: uuid(1), toWarehouseId: uuid(2) }]);
});
