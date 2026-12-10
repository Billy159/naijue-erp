import assert from 'node:assert/strict';
import test from 'node:test';
import { entityId, businessDate, version } from '../../../../packages/domain/src/values.ts';
import { yintaiInventoryHeader } from '../inventory/yintai-workbook.ts';
import { assertTransferDetailsUnchanged, buildTransferYintaiRows, createTransferYintaiWorkbook, transferYintaiFilename, type YintaiProductMetadata } from './yintai-export.ts';
import type { TransferDetailDto } from './contracts.ts';
import { ReadScope } from '../loading/read-scope.ts';
import type { ProductFullPageReadOnlyReader } from '../products/product-page-contracts.ts';

const skuYL = entityId('sku', '00000000-0000-4000-8000-000000000001');
const skuC40 = entityId('sku', '00000000-0000-4000-8000-000000000002');
const prodY = entityId('product', '00000000-0000-4000-8000-000000000011');
const prodC = entityId('product', '00000000-0000-4000-8000-000000000012');
const tr1Id = entityId('transfer', '00000000-0000-4000-8000-000000000101');
const tr2Id = entityId('transfer', '00000000-0000-4000-8000-000000000102');

function sampleTransfer(id: ReturnType<typeof entityId<'transfer'>>, number: string, lines: TransferDetailDto['document']['lines']): TransferDetailDto {
  return {
    stockBasis: 'RUNTIME_LEDGER',
    references: {
      fromWarehouseName: '杭州多立方总仓',
      toWarehouseName: '舟山银泰ST仓库',
      fromHallName: '总仓',
      toHallName: '舟山银泰',
      responsibleName: '陈建华',
      createdByName: '陈建华',
      approvedByName: '陈建华',
    },
    catalog: {
      skus: [
        { skuId: skuYL, productId: prodY, productCode: 'Y26801', productName: '轻薄立领羽绒服', colorId: entityId('color', '00000000-0000-4000-8000-000000000021'), colorName: '黑色', fitId: entityId('fit', '00000000-0000-4000-8000-000000000031'), fitName: '常规', sizeId: entityId('size', '00000000-0000-4000-8000-000000000041'), sizeGroupId: entityId('sizeGroup', '00000000-0000-4000-8000-000000000051') },
        { skuId: skuC40, productId: prodC, productCode: 'C26112', productName: '免烫商务长袖衬衫', colorId: entityId('color', '00000000-0000-4000-8000-000000000022'), colorName: '白色', fitId: entityId('fit', '00000000-0000-4000-8000-000000000031'), fitName: '常规', sizeId: entityId('size', '00000000-0000-4000-8000-000000000042'), sizeGroupId: entityId('sizeGroup', '00000000-0000-4000-8000-000000000052') },
      ],
      sizeGroups: [
        { sizeGroupId: entityId('sizeGroup', '00000000-0000-4000-8000-000000000051'), code: 'G1', name: '上衣', members: [{ sizeId: entityId('size', '00000000-0000-4000-8000-000000000041'), code: 'L', name: 'L', displayOrder: 1 }] },
        { sizeGroupId: entityId('sizeGroup', '00000000-0000-4000-8000-000000000052'), code: 'G2', name: '衬衫', members: [{ sizeId: entityId('size', '00000000-0000-4000-8000-000000000042'), code: '40', name: '40', displayOrder: 1 }] },
      ],
    },
    document: {
      header: {
        id,
        number,
        businessDate: businessDate('2026-12-09'),
        fromWarehouseId: entityId('warehouse', '00000000-0000-4000-8000-000000000061'),
        toWarehouseId: entityId('warehouse', '00000000-0000-4000-8000-000000000062'),
        status: 'APPROVED',
        version: version(2),
        note: null,
        responsibleStaffId: entityId('staff', '00000000-0000-4000-8000-000000000071'),
        createdByAccountId: entityId('account', '00000000-0000-4000-8000-000000000081'),
        createdRole: 'ADMIN',
        createdHallId: null,
        approvedByAccountId: entityId('account', '00000000-0000-4000-8000-000000000081'),
        approvedAt: '2026-12-09T10:00:00Z',
        createdAt: '2026-12-09T09:00:00Z',
        updatedAt: '2026-12-09T10:00:00Z',
      },
      lines,
    },
  };
}

test('buildTransferYintaiRows uses exact Yintai header and merges same SKU across multiple transfers', () => {
  const t1 = sampleTransfer(tr1Id, 'AL-2026-12-0132', [
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000201'), transferId: tr1Id, lineNo: 1, isCurrent: true, skuId: skuYL, quantity: '2', snapshot: { productCode: 'Y26801', productName: '轻薄立领羽绒服', colorName: '黑色', fitName: '常规', sizeName: 'L', barcode: 'OLD-1' } },
  ]);
  const t2 = sampleTransfer(tr2Id, 'AL-2026-12-0127', [
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000202'), transferId: tr2Id, lineNo: 1, isCurrent: true, skuId: skuYL, quantity: '3', snapshot: { productCode: 'Y26801', productName: '轻薄立领羽绒服', colorName: '黑色', fitName: '常规', sizeName: 'L', barcode: 'OLD-1' } },
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000203'), transferId: tr2Id, lineNo: 2, isCurrent: true, skuId: skuC40, quantity: '4', snapshot: { productCode: 'C26112', productName: '免烫商务长袖衬衫', colorName: '白色', fitName: '常规', sizeName: '40', barcode: null } },
  ]);
  const meta = new Map<string, YintaiProductMetadata>([
    [prodY, { code: 'Y26801', name: '轻薄立领羽绒服', systemCode: 'NJ-Y26801', categoryLabel: '羽绒服', retailPrice: '1280.00', barcodes: new Map([[skuYL, '6942610801351']]) }],
    [prodC, { code: 'C26112', name: '免烫商务长袖衬衫', systemCode: 'NJ-C26112', categoryLabel: '长袖衬衫', retailPrice: '529.00', barcodes: new Map() }],
  ]);

  const rows = buildTransferYintaiRows([t1, t2], meta);
  assert.deepEqual(rows[0], yintaiInventoryHeader);
  assert.deepEqual(rows.slice(1), [
    ['6942610801351', 'Y26801', '轻薄立领羽绒服', 'NJ-Y26801', '羽绒服', '1280.00', '黑色', 'L', '5', ''],
    ['', 'C26112', '免烫商务长袖衬衫', 'NJ-C26112', '长袖衬衫', '529.00', '白色', '40', '4', ''],
  ]);
  assert.equal(transferYintaiFilename([t1]), '调拨单银泰模板-AL-2026-12-0132.xlsx');
  assert.match(transferYintaiFilename([t1, t2]), /^调拨单银泰模板-合并2张-\d{8}\.xlsx$/);
});

test('createTransferYintaiWorkbook fetches deduplicated product metadata and delegates workbook rows', async () => {
  const t1 = sampleTransfer(tr1Id, 'AL-2026-12-0132', [
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000201'), transferId: tr1Id, lineNo: 1, isCurrent: true, skuId: skuYL, quantity: '1', snapshot: { productCode: 'Y26801', productName: '轻薄立领羽绒服', colorName: '黑色', fitName: '常规', sizeName: 'L', barcode: null } },
  ]);
  const t2 = sampleTransfer(tr2Id, 'AL-2026-12-0133', [
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000202'), transferId: tr2Id, lineNo: 1, isCurrent: true, skuId: skuYL, quantity: '2', snapshot: { productCode: 'Y26801', productName: '轻薄立领羽绒服', colorName: '黑色', fitName: '常规', sizeName: 'L', barcode: null } },
  ]);
  let baseCalls = 0, barcodeCalls = 0;
  let capturedRows: readonly (readonly string[])[] = [];
  const reader: ProductFullPageReadOnlyReader = {
    base: {
      read: async () => {
        baseCalls++;
        return { productId: prodY, code: 'Y26801', name: '轻薄立领羽绒服', categoryLabel: '羽绒服', yearLabel: null, seasonLabel: null, supplierLabel: null, systemCode: 'NJ-Y26801', retailPrice: '1280.00' };
      },
    },
    barcodes: {
      read: async () => {
        barcodeCalls++;
        return {
          kind: 'SKU_PAGE', productId: prodY, version: 1, page: 1, pageSize: 100, totalSkus: 1, defaultScheme: { state: 'NOT_SET' },
          items: [{ skuId: skuYL, skuCode: 'Y26801-BLK-L', skuEnabled: true, colorId: '00000000-0000-4000-8000-000000000021', colorLabel: '黑色', fitId: '00000000-0000-4000-8000-000000000031', fitLabel: '常规', sizeId: '00000000-0000-4000-8000-000000000041', sizeLabel: 'L', main: { id: 'b1', barcode: '6942610801351', kind: 'MAIN', enabled: true, schemeId: null }, firstConfirmedOld: null, confirmedOldCount: 0, bindingCount: 1, disabledMainCount: 0 }],
        };
      },
    },
  };
  const scope = new ReadScope({ accountId: '00000000-0000-4000-8000-000000000081', sessionRevision: '1', permissionRevision: '1' }, 'route-1', null, () => {});

  const result = await createTransferYintaiWorkbook([t1, t2], scope, reader, scope.signal, async rows => {
    capturedRows = rows;
    return new Uint8Array([0x50, 0x4b]);
  });
  assert.equal(baseCalls, 1);
  assert.equal(barcodeCalls, 1);
  assert.equal(result.dataRowCount, 1);
  assert.deepEqual(capturedRows, [
    yintaiInventoryHeader,
    ['6942610801351', 'Y26801', '轻薄立领羽绒服', 'NJ-Y26801', '羽绒服', '1280.00', '黑色', 'L', '3', ''],
  ]);
});

test('buildTransferYintaiRows keeps barcode-less SKUs with different fits separate', () => {
  const skuFitA = entityId('sku', '00000000-0000-4000-8000-000000000003');
  const skuFitB = entityId('sku', '00000000-0000-4000-8000-000000000004');
  const base = sampleTransfer(tr1Id, 'AL-2026-12-0139', [
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000211'), transferId: tr1Id, lineNo: 1, isCurrent: true, skuId: skuFitA, quantity: '2', snapshot: { productCode: 'C26112', productName: '免烫商务长袖衬衫', colorName: '白色', fitName: 'A版', sizeName: '40', barcode: null } },
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000212'), transferId: tr1Id, lineNo: 2, isCurrent: true, skuId: skuFitB, quantity: '3', snapshot: { productCode: 'C26112', productName: '免烫商务长袖衬衫', colorName: '白色', fitName: 'B版', sizeName: '40', barcode: null } },
  ]);
  const detail: TransferDetailDto = {
    ...base,
    catalog: {
      ...base.catalog,
      skus: [
        { skuId: skuFitA, productId: prodC, productCode: 'C26112', productName: '免烫商务长袖衬衫', colorId: entityId('color', '00000000-0000-4000-8000-000000000022'), colorName: '白色', fitId: entityId('fit', '00000000-0000-4000-8000-000000000031'), fitName: 'A版', sizeId: entityId('size', '00000000-0000-4000-8000-000000000042'), sizeGroupId: entityId('sizeGroup', '00000000-0000-4000-8000-000000000052') },
        { skuId: skuFitB, productId: prodC, productCode: 'C26112', productName: '免烫商务长袖衬衫', colorId: entityId('color', '00000000-0000-4000-8000-000000000022'), colorName: '白色', fitId: entityId('fit', '00000000-0000-4000-8000-000000000032'), fitName: 'B版', sizeId: entityId('size', '00000000-0000-4000-8000-000000000042'), sizeGroupId: entityId('sizeGroup', '00000000-0000-4000-8000-000000000052') },
      ],
    },
  };
  const meta = new Map<string, YintaiProductMetadata>([
    [prodC, { code: 'C26112', name: '免烫商务长袖衬衫', systemCode: 'NJ-C26112', categoryLabel: '长袖衬衫', retailPrice: '529.00', barcodes: new Map() }],
  ]);
  const rows = buildTransferYintaiRows([detail], meta);
  assert.deepEqual(rows.slice(1), [
    ['', 'C26112', '免烫商务长袖衬衫', 'NJ-C26112', '长袖衬衫', '529.00', '白色', '40', '2', ''],
    ['', 'C26112', '免烫商务长袖衬衫', 'NJ-C26112', '长袖衬衫', '529.00', '白色', '40', '3', ''],
  ]);
});

test('assertTransferDetailsUnchanged rejects voided or version-changed transfer details', () => {
  const ok = sampleTransfer(tr1Id, 'AL-2026-12-0132', []);
  assert.doesNotThrow(() => assertTransferDetailsUnchanged([{ documentId: tr1Id, version: 2, number: 'AL-2026-12-0132' }], [ok]));
  assert.throws(() => assertTransferDetailsUnchanged([{ documentId: tr1Id, version: 1, number: 'AL-2026-12-0132' }], [ok]), /状态或内容已更新/);
  const voided: TransferDetailDto = { ...ok, document: { ...ok.document, header: { ...ok.document.header, status: 'VOID' } } };
  assert.throws(() => assertTransferDetailsUnchanged([{ documentId: tr1Id, version: 2, number: 'AL-2026-12-0132' }], [voided]), /状态或内容已更新/);
});

test('createTransferYintaiWorkbook rejects VOID transfer details', async () => {
  const base = sampleTransfer(tr1Id, 'AL-2026-12-0132', []);
  const voided: TransferDetailDto = { ...base, document: { ...base.document, header: { ...base.document.header, status: 'VOID' } } };
  const scope = new ReadScope({ accountId: '00000000-0000-4000-8000-000000000081', sessionRevision: '1', permissionRevision: '1' }, 'route-1', null, () => {});
  await assert.rejects(() => createTransferYintaiWorkbook([voided], scope, {}, scope.signal), /已作废单据不支持导出银泰模版/);
});

test('buildTransferYintaiRows does not fall back to disabled snapshot barcode when SKU barcodes were read', () => {
  const t1 = sampleTransfer(tr1Id, 'AL-2026-12-0132', [
    { id: entityId('transferLine', '00000000-0000-4000-8000-000000000201'), transferId: tr1Id, lineNo: 1, isCurrent: true, skuId: skuYL, quantity: '2', snapshot: { productCode: 'Y26801', productName: '轻薄立领羽绒服', colorName: '黑色', fitName: '常规', sizeName: 'L', barcode: 'DISABLED-OLD-CODE' } },
  ]);
  const meta = new Map<string, YintaiProductMetadata>([
    [prodY, { code: 'Y26801', name: '轻薄立领羽绒服', systemCode: 'NJ-Y26801', categoryLabel: '羽绒服', retailPrice: '1280.00', barcodes: new Map(), seenSkus: new Set([skuYL]) }],
  ]);
  const rows = buildTransferYintaiRows([t1], meta);
  assert.equal(rows[1]![0], '');
});
