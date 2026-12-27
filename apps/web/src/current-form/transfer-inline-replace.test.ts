import test from 'node:test';
import assert from 'node:assert/strict';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentTransferWarehouse } from '../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-ports.ts';
import { ReadContext } from '../loading/read-scope.ts';
import { TransferProposalSession, transferProposalLineIdentity, transferProposalRowKey, type TransferProposalReader } from './transfer-proposal.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const groupAId = entityId('sizeGroup', uid(2));
const groupBId = entityId('sizeGroup', uid(3));
const sizeSId = entityId('size', uid(6));
const sizeMId = entityId('size', uid(7));
const size30Id = entityId('size', uid(8));
const groupA: DictionarySizeGroup = {
  id: groupAId,
  name: '上装尺码',
  sizes: [
    { id: sizeSId, name: '165/S', displayOrder: 1 },
    { id: sizeMId, name: '170/M', displayOrder: 2 },
  ],
};
const groupB: DictionarySizeGroup = {
  id: groupBId,
  name: '裤装尺码',
  sizes: [
    { id: size30Id, name: '30', displayOrder: 1 },
  ],
};

const prod1: CurrentFormProduct = { id: entityId('product', uid(10)), code: 'P001', name: '衬衫一', sizeGroupId: groupAId, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };
const prod2: CurrentFormProduct = { id: entityId('product', uid(11)), code: 'P002', name: '衬衫二', sizeGroupId: groupAId, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };
const prodPants: CurrentFormProduct = { id: entityId('product', uid(12)), code: 'K001', name: '西裤一', sizeGroupId: groupBId, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };

const whiteId = entityId('color', uid(20));
const blueId = entityId('color', uid(21));
const fitAId = entityId('fit', uid(30));
const fitYId = entityId('fit', uid(31));

const skuW_A_S: CurrentFormSku = { id: entityId('sku', uid(40)), skuCode: 'P001-W-A-S', productId: prod1.id, productCode: prod1.code, productName: prod1.name, colorId: whiteId, colorName: '白色', fitId: fitAId, fitName: 'A版', standardFit: true, sizeId: sizeSId, sizeName: '165/S', sizeGroupId: groupAId, barcodeAvailability: 'UNAVAILABLE' };
const skuW_A_M: CurrentFormSku = { ...skuW_A_S, id: entityId('sku', uid(41)), skuCode: 'P001-W-A-M', sizeId: sizeMId, sizeName: '170/M' };
const skuB_A_S: CurrentFormSku = { ...skuW_A_S, id: entityId('sku', uid(42)), skuCode: 'P001-B-A-S', colorId: blueId, colorName: '蓝色' };
const skuB_Y_S: CurrentFormSku = { ...skuB_A_S, id: entityId('sku', uid(43)), skuCode: 'P001-B-Y-S', fitId: fitYId, fitName: 'Y版', standardFit: false };
const skuP2_S: CurrentFormSku = { ...skuW_A_S, id: entityId('sku', uid(44)), skuCode: 'P002-W-A-S', productId: prod2.id, productCode: prod2.code, productName: prod2.name };
const skuPants_30: CurrentFormSku = { id: entityId('sku', uid(45)), skuCode: 'K001-W-A-30', productId: prodPants.id, productCode: prodPants.code, productName: prodPants.name, colorId: whiteId, colorName: '白色', fitId: fitAId, fitName: 'A版', standardFit: true, sizeId: size30Id, sizeName: '30', sizeGroupId: groupBId, barcodeAvailability: 'UNAVAILABLE' };

const wh = (n: number): CurrentTransferWarehouse => ({ id: entityId('warehouse', uid(n)), name: `WH-${n}`, hallId: entityId('hall', uid(50)), hallName: 'H', enabled: true, hallEnabled: true, hasNonzeroInventory: false });
const page = <T>(items: readonly T[]): CurrentFormPage<T> => ({ page: 1, pageSize: 20, exactTotal: BigInt(items.length), items });

function makeSession(skuMap: Record<string, readonly CurrentFormSku[]>, overrides: Partial<TransferProposalReader> = {}) {
  const ctx = new ReadContext({ accountId: uid(99), sessionRevision: 'r1', permissionRevision: 'p1' });
  const scope = ctx.createScope('inline-replace-test');
  const reader: TransferProposalReader = {
    readProducts: async () => page([prod1, prod2, prodPants]),
    readProductSkus: async ({ productId }) => page(skuMap[productId] ?? []),
    readTransferWarehouses: async () => page([wh(60), wh(61)]),
    ...overrides,
  };
  return { session: new TransferProposalSession(scope, reader), ctx };
}

test('replaceCommittedRowSpec updates color/fit in-place, preserves order, handles missing SKU locally, and restores snapshot when switched back', () => {
  const allP1 = [skuW_A_S, skuW_A_M, skuB_A_S, skuB_Y_S];
  const { session } = makeSession({ [prod1.id]: allP1 });
  const snap = { productCode: 'P001', productName: '衬衫一', colorName: '白色', fitName: 'A版', sizeName: '165/S', barcode: null };
  assert.equal(session.initializeFromSaved({
    businessDate: '2026-12-14',
    note: '',
    from: wh(60),
    to: wh(61),
    lines: [
      { sku: skuW_A_S, product: prod1, quantity: '2', existingLineId: uid(80), sourceSnapshot: snap },
      { sku: skuW_A_M, product: prod1, quantity: '3', existingLineId: uid(81) },
      { sku: skuP2_S, product: prod2, quantity: '5', existingLineId: uid(82) },
    ],
  }), true);

  const rowKeyW = transferProposalRowKey(skuW_A_S);
  // Switch White -> Blue: S resolves to skuB_A_S, M has no SKU so becomes local specification with groupA
  const res = session.replaceCommittedRowSpec(rowKeyW, 'color', blueId, allP1, groupA, false);
  assert.equal(res.status, 'updated');
  const lines = session.getSnapshot().draft.lines;
  assert.equal(lines.length, 3);
  assert.equal(lines[0]!.sku?.id, skuB_A_S.id);
  assert.equal(lines[0]!.quantity, '2');
  assert.equal(lines[0]!.existingLineId, uid(80));
  assert.equal(lines[0]!.sourceSnapshot, undefined);
  assert.equal(lines[1]!.sku, null);
  assert.equal(transferProposalLineIdentity(lines[1]!).colorId, blueId);
  assert.equal(lines[1]!.quantity, '3');
  // Row order preserved: prod2 stays at index 2
  assert.equal(lines[2]!.sku?.id, skuP2_S.id);
  // Proposal validates cleanly for native SAVE
  const proposal = session.saveProposal(entityId('transfer', uid(90)));
  assert.ok(proposal);
  assert.equal(proposal.lines.length, 3);

  // Switch back Blue -> White restores original sourceSnapshot on existingLineId
  const back = session.replaceCommittedRowSpec(res.targetRowKey!, 'color', whiteId, allP1, groupA, false);
  assert.equal(back.status, 'updated');
  assert.equal(session.getSnapshot().draft.lines[0]!.sku?.id, skuW_A_S.id);
  assert.deepEqual(session.getSnapshot().draft.lines[0]!.sourceSnapshot, snap);
  session.dispose();
});

test('replaceCommittedRowSpec detects collision, asks merge confirmation, and merges quantities without duplicating existingLineId', () => {
  const allP1 = [skuW_A_S, skuW_A_M, skuB_A_S];
  const { session } = makeSession({ [prod1.id]: allP1 });
  assert.equal(session.initializeFromSaved({
    businessDate: '2026-12-14',
    note: '',
    from: wh(60),
    to: wh(61),
    lines: [
      { sku: skuW_A_S, product: prod1, quantity: '4', existingLineId: uid(80) },
      { sku: skuW_A_M, product: prod1, quantity: '2', existingLineId: uid(81) },
      { sku: skuB_A_S, product: prod1, quantity: '3', existingLineId: uid(82) },
    ],
  }), true);

  const rowKeyW = transferProposalRowKey(skuW_A_S);
  const before = session.getSnapshot().draft;
  const check = session.replaceCommittedRowSpec(rowKeyW, 'color', blueId, allP1, groupA, false);
  assert.equal(check.status, 'needs-merge');
  assert.equal(check.movingQuantity, '6');
  assert.equal(session.getSnapshot().draft, before, 'must not mutate before confirm');

  const merged = session.replaceCommittedRowSpec(rowKeyW, 'color', blueId, allP1, groupA, true);
  assert.equal(merged.status, 'updated');
  const lines = session.getSnapshot().draft.lines;
  assert.equal(lines.length, 2);
  const blueS = lines.find(l => transferProposalLineIdentity(l).sizeId === groupA.sizes[0]!.id)!;
  const blueM = lines.find(l => transferProposalLineIdentity(l).sizeId === groupA.sizes[1]!.id)!;
  assert.equal(blueS.quantity, '7');
  assert.equal(blueS.existingLineId, uid(82), 'retains target existingLineId');
  assert.equal(blueM.quantity, '2');
  assert.equal(blueM.existingLineId, uid(81), 'carries unique existingLineId for non-overlapping size');
  assert.ok(session.saveProposal(entityId('transfer', uid(90))));
  session.dispose();
});

test('replaceCommittedRowWithProduct preserves quantities on same sizeGroup and clears quantities on different sizeGroup', async () => {
  const { session } = makeSession({
    [prod1.id]: [skuW_A_S],
    [prod2.id]: [skuP2_S],
    [prodPants.id]: [skuPants_30],
  });
  assert.equal(session.initializeFromSaved({
    businessDate: '2026-12-14',
    note: '',
    from: wh(60),
    to: wh(61),
    lines: [{ sku: skuW_A_S, product: prod1, quantity: '5', existingLineId: uid(80) }],
  }), true);

  // Same size group -> carries quantity and auto-selects sole color/fit
  const sameRes = await session.replaceCommittedRowWithProduct(transferProposalRowKey(skuW_A_S), prod2);
  assert.equal(sameRes.ok, true);
  assert.equal(sameRes.clearedQuantities, false);
  assert.equal(sameRes.readyForQty, true);
  assert.equal(session.getSnapshot().draft.lines.length, 0);
  const pending1 = session.getSnapshot().pendingRows[0]!;
  assert.equal(pending1.product.id, prod2.id);
  assert.equal(pending1.sizeQuantities[groupA.sizes[0]!.id], '5');

  // Switch pending row to different size group -> clears incompatible quantities and keeps rowId
  const diffRes = await session.replacePendingRowProduct(pending1.id, prodPants);
  assert.equal(diffRes.ok, true);
  assert.equal(diffRes.rowId, pending1.id);
  assert.equal(diffRes.clearedQuantities, true);
  assert.equal(diffRes.readyForQty, true);
  const pending2 = session.getSnapshot().pendingRows[0]!;
  assert.equal(pending2.product.id, prodPants.id);
  assert.deepEqual(pending2.sizeQuantities, {});
  assert.equal(pending2.color?.id, whiteId);
  assert.equal(pending2.fit?.id, fitAId);
  session.dispose();
});

test('zero-SKU products remove new pending rows and roll back committed/pending replacements intact', async () => {
  const emptyProd: CurrentFormProduct = { ...prod1, id: entityId('product', uid(99)), code: 'D5513401-1深灰', name: '针织衫' };
  const { session } = makeSession({
    [prod1.id]: [skuW_A_S],
    [emptyProd.id]: [],
  });
  assert.equal(session.initializeFromSaved({
    businessDate: '2026-12-14',
    note: '',
    from: wh(60),
    to: wh(61),
    lines: [{ sku: skuW_A_S, product: prod1, quantity: '5', existingLineId: uid(81) }],
  }), true);

  // 1. Adding a 0-SKU product removes placeholder row and publishes empty-SKU notice
  const addRes = await session.addPendingRowDirect(emptyProd);
  assert.equal(addRes.ok, false);
  assert.equal(session.getSnapshot().pendingRows.length, 0);
  assert.match(session.getSnapshot().notice ?? '', /暂无可用规格/);

  // 2. Replacing a committed row with a 0-SKU product restores original line & quantity intact
  const replCommitted = await session.replaceCommittedRowWithProduct(transferProposalRowKey(skuW_A_S), emptyProd);
  assert.equal(replCommitted.ok, false);
  assert.equal(session.getSnapshot().pendingRows.length, 0);
  assert.equal(session.getSnapshot().draft.lines.length, 1);
  assert.equal(session.getSnapshot().draft.lines[0]!.sku?.id, skuW_A_S.id);
  assert.equal(session.getSnapshot().draft.lines[0]!.quantity, '5');
  assert.match(session.getSnapshot().notice ?? '', /暂无可用规格/);

  // 3. Replacing a pending row with a 0-SKU product restores original pending row intact
  const addValid = await session.addPendingRowDirect(prod1);
  assert.equal(addValid.ok, true);
  assert.ok(addValid.rowId);
  session.setPendingRowSizeQuantity(addValid.rowId, groupA, groupA.sizes[0]!.id, '3');
  const replPending = await session.replacePendingRowProduct(addValid.rowId, emptyProd);
  assert.equal(replPending.ok, false);
  assert.equal(session.getSnapshot().pendingRows.length, 1);
  assert.equal(session.getSnapshot().pendingRows[0]!.product.id, prod1.id);
  assert.equal(session.getSnapshot().pendingRows[0]!.sizeQuantities[groupA.sizes[0]!.id], '3');
  assert.match(session.getSnapshot().notice ?? '', /暂无可用规格/);
  session.dispose();
});

for (const source of ['pending', 'saved']) for (const reentry of ['scan', 'manual']) {
  test(`transfer undo merges deleted ${source} M4 with ${reentry} M1 into one save line`, async () => {
    const { session } = makeSession({ [prod1.id]: [skuW_A_M] }, {
      readBarcode: async ({ barcode }) => ({ state: 'FOUND', barcode, sku: skuW_A_M, binding: { id: uid(85), kind: 'MAIN' } }),
    });
    const add = async (qty: string) => {
      const { rowId } = await session.addPendingRowDirect(prod1);
      assert.ok(rowId);
      assert.ok(session.setPendingRowSizeQuantity(rowId, groupA, sizeMId, qty));
      return rowId;
    };
    if (source === 'saved') {
      assert.ok(session.initializeFromSaved({ businessDate: '2026-12-14', from: wh(60), to: wh(61), note: '',
        lines: [{ sku: skuW_A_M, product: prod1, quantity: '4', existingLineId: uid(80) }] }));
    } else {
      session.selectWarehouseDirect('FROM', wh(60));
      session.selectWarehouseDirect('TO', wh(61));
    }
    const undo = session.deleteRowWithUndo(source === 'saved' ? { group: transferProposalRowKey(skuW_A_M) } : { pendingId: await add('4') });
    assert.ok(undo);
    if (reentry === 'scan') assert.ok(await session.createScanner().scan('12345'));
    else await add('1');
    assert.ok(undo());
    assert.equal(undo(), false);
    const proposal = session.saveProposal(source === 'saved' ? uid(90) : null);
    assert.ok(proposal, session.getSnapshot().errors.join());
    assert.equal(proposal.lines.length, 1);
    assert.equal(proposal.lines[0]!.quantity, '5');
    assert.equal(proposal.lines[0]!.existingLineId, source === 'saved' ? uid(80) : null);
    session.dispose();
  });
}

test('transfer retry after deleting and restoring an in-flight same-group replacement retains quantities in place', async () => {
  const map = { [prod1.id]: [skuW_A_S], [prod2.id]: [] as CurrentFormSku[] };
  const { session } = makeSession(map);
  const { rowId } = await session.addPendingRowDirect(prod1);
  assert.ok(rowId);
  session.setPendingRowSizeQuantity(rowId, groupA, sizeSId, '4');
  const loading = session.replacePendingRowProduct(rowId, prod2);
  assert.equal(session.getSnapshot().pendingRows[0]!.phase, 'loading');
  const undo = session.deleteRowWithUndo({ pendingId: rowId });
  assert.ok(undo?.());
  await loading;
  await session.retryPendingRow(rowId);
  assert.equal(session.getSnapshot().pendingRows[0]!.sizeQuantities[sizeSId], '4');
  map[prod2.id] = [skuP2_S];
  await session.retryPendingRow(rowId);
  const [row] = session.getSnapshot().pendingRows;
  assert.equal(row!.id, rowId);
  assert.equal(row!.phase, 'ready');
  assert.equal(row!.product.id, prod2.id);
  assert.equal(row!.sizeQuantities[sizeSId], '4');
  session.selectWarehouseDirect('FROM', wh(60));
  session.selectWarehouseDirect('TO', wh(61));
  assert.equal(session.saveProposal(null)?.lines[0]?.quantity, '4');
  session.dispose();
});

test('transfer undo + retry merges in-flight replacement with rescanned same SKU, and cross-size non-SKU undo attaches anchor product', async () => {
  // 1) In-flight replacement S=4 -> delete -> rescan target SKU S=1 -> undo -> retry => merges into 5
  const map = { [prod1.id]: [skuW_A_S], [prod2.id]: [] as CurrentFormSku[] };
  const { session } = makeSession(map, {
    readBarcode: async ({ barcode }) => ({ state: 'FOUND', barcode, sku: skuP2_S, binding: { id: uid(86), kind: 'MAIN' } }),
  });
  session.selectWarehouseDirect('FROM', wh(60));
  session.selectWarehouseDirect('TO', wh(61));
  const { rowId } = await session.addPendingRowDirect(prod1);
  assert.ok(rowId);
  session.setPendingRowSizeQuantity(rowId, groupA, sizeSId, '4');
  const loading = session.replacePendingRowProduct(rowId, prod2);
  const undo = session.deleteRowWithUndo({ pendingId: rowId });
  assert.ok(await session.createScanner().scan('12345'));
  assert.ok(undo?.());
  await loading;
  map[prod2.id] = [skuP2_S];
  await session.retryPendingRow(rowId);
  const saved1 = session.saveProposal(null);
  assert.ok(saved1, session.getSnapshot().errors.join());
  assert.equal(saved1.lines.length, 1);
  assert.equal(saved1.lines[0]!.quantity, '5');
  session.dispose();

  // 2) Pending row with uncreated SKU size S=4 -> delete -> scan M=1 -> undo => attaches product anchor so both M=1 and S=4 save cleanly
  const { session: s2 } = makeSession({ [prod1.id]: [skuW_A_M] }, {
    readBarcode: async ({ barcode }) => ({ state: 'FOUND', barcode, sku: skuW_A_M, binding: { id: uid(87), kind: 'MAIN' } }),
  });
  s2.selectWarehouseDirect('FROM', wh(60));
  s2.selectWarehouseDirect('TO', wh(61));
  const added = await s2.addPendingRowDirect(prod1);
  assert.ok(added.rowId);
  assert.ok(s2.setPendingRowSizeQuantity(added.rowId, groupA, sizeSId, '4'));
  const undo2 = s2.deleteRowWithUndo({ pendingId: added.rowId });
  assert.ok(await s2.createScanner().scan('12345'));
  assert.ok(undo2?.());
  const saved2 = s2.saveProposal(null);
  assert.ok(saved2, s2.getSnapshot().errors.join());
  assert.equal(saved2.lines.length, 2);
  s2.dispose();

  // 3) Multi-color in-flight replacement S=4 -> delete -> rescan blue S=1 -> undo -> retry -> manual select blue => merges into 5
  const multiMap = { [prod2.id]: [skuP2_S], [prod1.id]: [] as CurrentFormSku[] };
  const { session: s3 } = makeSession(multiMap, {
    readBarcode: async ({ barcode }) => ({ state: 'FOUND', barcode, sku: skuB_A_S, binding: { id: uid(88), kind: 'MAIN' } }),
  });
  s3.selectWarehouseDirect('FROM', wh(60));
  s3.selectWarehouseDirect('TO', wh(61));
  const r3 = await s3.addPendingRowDirect(prod2);
  assert.ok(r3.rowId);
  s3.setPendingRowSizeQuantity(r3.rowId, groupA, sizeSId, '4');
  const load3 = s3.replacePendingRowProduct(r3.rowId, prod1);
  const undo3 = s3.deleteRowWithUndo({ pendingId: r3.rowId });
  assert.ok(await s3.createScanner().scan('12345'));
  assert.ok(undo3?.());
  await load3;
  multiMap[prod1.id] = [skuW_A_S, skuB_A_S];
  await s3.retryPendingRow(r3.rowId);
  assert.ok(s3.selectPendingRowSpec(r3.rowId, 'color', blueId));
  const saved3 = s3.saveProposal(null);
  assert.ok(saved3, s3.getSnapshot().errors.join());
  assert.equal(saved3.lines.length, 1);
  assert.equal(saved3.lines[0]!.quantity, '5');
  s3.dispose();
});
