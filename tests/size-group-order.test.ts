import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANONICAL_SIZE_GROUP_ORDER,
  UNKNOWN_SIZE_GROUP_RANK,
  UNRANKED_SIZE_GROUP_RANK,
  compareSizeGroupRank,
  sizeGroupLabelRank,
  sizeGroupLabelRankSql,
  sizeGroupRank,
  sizeGroupRankSql,
} from '../packages/domain/src/size-group-order.ts';
import { transferMatrix } from '../apps/web/src/transfers/matrix.ts';
import { createInventoryPrintHtml, inventoryWorkbookRows } from '../apps/web/src/inventory/output-adapter.ts';
import { defaultDisplaySettings, emptyInventoryFilter, type InventoryOutputData, type InventoryProduct } from '../apps/web/src/inventory/contracts.ts';
import { makeSyntheticInventoryProduct } from '../apps/web/tests/synthetic-reader.ts';

test('canonical size group order matches 1男装上衣尺码 2男装裤子尺码 3女装尺码组 4配饰均码 5童装尺码', () => {
  assert.deepEqual(
    CANONICAL_SIZE_GROUP_ORDER.map(item => [item.rank, item.code, item.name]),
    [
      [1, 'UPPER', '男装上衣尺码'],
      [2, 'PANTS', '男装裤子尺码'],
      [3, 'WOMEN', '女装尺码组'],
      [4, 'FREE', '配饰均码'],
      [5, 'KIDS', '童装尺码'],
    ],
  );

  const shuffled = [
    { code: 'KIDS', name: '童装尺码' },
    { code: 'SHOES', name: '鞋码' },
    { code: 'FREE', name: '配饰均码' },
    { code: 'WOMEN', name: '女装尺码组' },
    { code: 'PANTS', name: '男装裤子尺码' },
    { code: 'UPPER', name: '男装上衣尺码' },
    null,
  ];
  const sorted = [...shuffled].sort(compareSizeGroupRank);
  assert.deepEqual(
    sorted.map(item => item?.name ?? null),
    ['男装上衣尺码', '男装裤子尺码', '女装尺码组', '配饰均码', '童装尺码', '鞋码', null],
  );
});

test('sizeGroupRank and sizeGroupLabelRank handle code, name, label, unranked, and empty inputs', () => {
  assert.equal(sizeGroupRank('UPPER'), 1);
  assert.equal(sizeGroupRank('pants'), 2);
  assert.equal(sizeGroupRank({ label: '女装尺码组' }), 3);
  assert.equal(sizeGroupRank({ name: '配饰均码' }), 4);
  assert.equal(sizeGroupRank({ code: 'KIDS', name: '童装尺码' }), 5);
  assert.equal(sizeGroupRank({ code: 'SHOES', name: '鞋码' }), UNRANKED_SIZE_GROUP_RANK);
  assert.equal(sizeGroupRank(null), UNKNOWN_SIZE_GROUP_RANK);
  assert.equal(sizeGroupRank(''), UNKNOWN_SIZE_GROUP_RANK);

  assert.equal(sizeGroupLabelRank('男装上衣尺码'), 1);
  assert.equal(sizeGroupLabelRank('配饰均码'), 4);
  assert.equal(sizeGroupLabelRank('男装上衣尺码\u3000'), UNRANKED_SIZE_GROUP_RANK);
  assert.equal(sizeGroupLabelRank('男装上衣尺码 '), UNRANKED_SIZE_GROUP_RANK);
  assert.equal(sizeGroupLabelRank('鞋码'), UNRANKED_SIZE_GROUP_RANK);
  assert.equal(sizeGroupLabelRank(undefined), UNKNOWN_SIZE_GROUP_RANK);
});

test('SQL generators produce exact rank order expressions', () => {
  const withAlias = sizeGroupRankSql('g');
  assert.match(withAlias, /WHEN upper\(g\.code\) = 'UPPER' OR g\.name = '男装上衣尺码' THEN 1/);
  assert.match(withAlias, /WHEN upper\(g\.code\) = 'FREE' OR g\.name = '配饰均码' THEN 4/);
  assert.match(withAlias, /WHEN upper\(g\.code\) = 'KIDS' OR g\.name = '童装尺码' THEN 5/);

  const labelSql = sizeGroupLabelRankSql('g.name');
  assert.match(labelSql, /WHEN g\.name = '男装上衣尺码' THEN 1/);
  assert.match(labelSql, /WHEN g\.name = '配饰均码' THEN 4/);
  assert.match(labelSql, /WHEN g\.name = '童装尺码' THEN 5/);
});

test('inventory export and print always order sections by canonical size group rank', () => {
  const mk = (index: number, groupId: string, groupLabel: string): InventoryProduct => ({
    ...makeSyntheticInventoryProduct(index, emptyInventoryFilter()),
    sizeGroup: { id: groupId, label: groupLabel },
  });
  const products = [
    mk(1, 'g-free', '配饰均码'),
    mk(2, 'g-kids', '童装尺码'),
    mk(3, 'g-women', '女装尺码组'),
    mk(4, 'g-pants', '男装裤子尺码'),
    mk(5, 'g-upper', '男装上衣尺码'),
  ];
  const data: InventoryOutputData = {
    readReference: 'inventory:test',
    exactTotalProducts: products.length,
    products,
    warehouseLabels: ['总仓'],
    allMatchesTotal: { knownQuantity: '5', completeness: 'complete', unknownCells: 0 },
  };
  const rows = inventoryWorkbookRows(data, emptyInventoryFilter(), defaultDisplaySettings, false);
  const groupTitles = rows.filter(row => row.length === 1 && row[0] !== '杰卫亚服饰 库存状况').map(row => row[0]);
  assert.deepEqual(groupTitles, ['男装上衣尺码', '男装裤子尺码', '女装尺码组', '配饰均码', '童装尺码']);

  const html = createInventoryPrintHtml(data, emptyInventoryFilter(), defaultDisplaySettings, false);
  const positions = ['男装上衣尺码', '男装裤子尺码', '女装尺码组', '配饰均码', '童装尺码'].map(label => html.indexOf(label));
  assert.ok(positions.every(pos => pos >= 0));
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i - 1]! < positions[i]!, 'HTML print sections should be in canonical size group order');
  }
});

test('transferMatrix orders sections by canonical size group rank regardless of input order', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const groups = [
    { sizeGroupId: id(5), code: 'KIDS', name: '童装尺码', members: [{ sizeId: id(15), code: '100', name: '100', displayOrder: 0 }] },
    { sizeGroupId: id(4), code: 'FREE', name: '配饰均码', members: [{ sizeId: id(14), code: '900', name: '均码', displayOrder: 0 }] },
    { sizeGroupId: id(3), code: 'WOMEN', name: '女装尺码组', members: [{ sizeId: id(13), code: '251', name: '150/XS', displayOrder: 0 }] },
    { sizeGroupId: id(2), code: 'PANTS', name: '男装裤子尺码', members: [{ sizeId: id(12), code: '901', name: '30', displayOrder: 0 }] },
    { sizeGroupId: id(1), code: 'UPPER', name: '男装上衣尺码', members: [{ sizeId: id(11), code: '201', name: '165/S', displayOrder: 0 }] },
  ];
  const skus = groups.map((g, i) => ({
    skuId: id(100 + i),
    productId: id(200 + i),
    productCode: `P00${i}`,
    productName: `商品${i}`,
    colorId: id(300),
    colorName: '黑色',
    fitId: id(400),
    fitName: 'A版',
    sizeId: g.members[0]!.sizeId,
    sizeGroupId: g.sizeGroupId,
  }));
  const lines = skus.map((sku, i) => ({
    id: id(500 + i),
    lineNo: i + 1,
    skuId: sku.skuId,
    quantity: '1',
    snapshot: {
      productCode: sku.productCode,
      productName: sku.productName,
      colorName: sku.colorName,
      fitName: sku.fitName,
      sizeName: groups[i]!.members[0]!.name,
      barcode: null,
    },
  }));
  const sections = transferMatrix({
    stockBasis: 'RUNTIME_LEDGER',
    document: { header: {} as never, lines: lines as never },
    references: {} as never,
    catalog: { skus: skus as never, sizeGroups: groups as never },
  });
  assert.deepEqual(
    sections.map(section => section.group.name),
    ['男装上衣尺码', '男装裤子尺码', '女装尺码组', '配饰均码', '童装尺码'],
  );
});
