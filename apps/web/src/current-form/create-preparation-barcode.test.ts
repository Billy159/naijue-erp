import test from 'node:test';
import assert from 'node:assert/strict';
import { entityId, version } from '../../../../packages/domain/src/values.ts';
import { ReadScope } from '../loading/read-scope.ts';
import { createTransferPreparationHttpClient, TransferNewDocumentSession } from './transfer-create.ts';
import { createSalesPreparationHttpClient } from './sales-create.ts';
import { TransferProposalSession } from './transfer-proposal.ts';
import { TransferCommandWorkspace } from '../transfers/commands/controller.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const identity = Object.freeze({ accountId: entityId('account', uid(1)), sessionRevision: '1', permissionRevision: '1' });
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('createTransferPreparationHttpClient accepts null barcode and rejects blank barcode', async () => {
  const transferId = uid(100), lineId = uid(101), fromId = uid(10), toId = uid(11), skuId = uid(20);
  const makeDraft = (barcode: string | null) => ({
    header: { id: transferId, number: 'DB-20261207-0001', businessDate: '2026-12-07', fromWarehouseId: fromId, toWarehouseId: toId, note: null },
    lines: [{ id: lineId, transferId, lineNo: 1, skuId, quantity: '2', isCurrent: true, snapshot: { productCode: 'P001', productName: '测试款', colorName: '黑色', fitName: '标准', sizeName: '170/M', barcode } }],
  });
  const intent = { businessDate: '2026-12-07', note: null, fromWarehouseId: fromId, toWarehouseId: toId, lines: [{ skuId, quantity: '2' }] };

  const okClient = createTransferPreparationHttpClient({ origin: 'https://erp.example', basePath: '/api', fetch: async () => jsonResponse(makeDraft(null)) });
  const draft = await okClient.prepareCreate(intent, new AbortController().signal);
  assert.equal(draft.lines[0]!.snapshot.barcode, null);

  const blankClient = createTransferPreparationHttpClient({ origin: 'https://erp.example', basePath: '/api', fetch: async () => jsonResponse(makeDraft('   ')) });
  await assert.rejects(() => blankClient.prepareCreate(intent, new AbortController().signal), { code: 'INVALID_RESPONSE' });
});

test('createSalesPreparationHttpClient accepts null barcode and rejects blank barcode', async () => {
  const salesId = uid(200), lineId = uid(201), hallId = uid(30), customerId = uid(31), salespersonId = uid(32), warehouseId = uid(33), skuId = uid(34);
  const makeDraft = (barcode: string | null) => ({
    header: { id: salesId, number: 'XS-20261207-0001', businessType: 'SALE', businessDate: '2026-12-07', hallId, customerId, salespersonId, warehouseId, grossAmount: '10000', orderDiscount: '0', netDue: '10000', note: null },
    lines: [{ id: lineId, salesId, lineNo: 1, skuId, quantity: '1', referencePrice: '10000', dealPrice: '10000', pricingRule: 'UNIT_PRICE', discountTenths: null, isGift: false, zeroConfirmed: false, lineAmount: '10000', allocatedDiscount: '0', isCurrent: true, snapshot: { productCode: 'P001', productName: '测试款', colorName: '黑色', fitName: '标准', sizeName: '170/M', barcode } }],
    settlements: [],
  });
  const intent = {
    businessType: 'SALE' as const, businessDate: '2026-12-07', note: null, hallId, customerId, salespersonId, warehouseId, orderDiscount: '0.00',
    lines: [{ skuId, quantity: '1', dealPrice: '100.00', pricingRule: 'UNIT_PRICE' as const, discountTenths: null, isGift: false, zeroConfirmed: false }],
    settlements: [],
  };

  const okClient = createSalesPreparationHttpClient({ origin: 'https://erp.example', basePath: '/api', fetch: async () => jsonResponse(makeDraft(null)) });
  const draft = await okClient.prepareCreate(intent, new AbortController().signal);
  assert.equal(draft.lines[0]!.snapshot.barcode, null);

  const blankClient = createSalesPreparationHttpClient({ origin: 'https://erp.example', basePath: '/api', fetch: async () => jsonResponse(makeDraft('')) });
  await assert.rejects(() => blankClient.prepareCreate(intent, new AbortController().signal), { code: 'INVALID_RESPONSE' });

  const minPriceClient = createSalesPreparationHttpClient({ origin: 'https://erp.example', basePath: '/api', fetch: async () => jsonResponse({ error: { code: 'BELOW_MINIMUM_PRICE', message: 'Sales request rejected' } }, 422) });
  await assert.rejects(() => minPriceClient.prepareCreate(intent, new AbortController().signal), { code: 'BELOW_MINIMUM_PRICE', status: 422 });
});

test('TransferNewDocumentSession saves draft with null barcode and surfaces specific server error codes', async () => {
  const from = { id: entityId('warehouse', uid(10)), name: '总仓', hallId: entityId('hall', uid(1)), hallName: '总部', enabled: true, hallEnabled: true, hasNonzeroInventory: false };
  const to = { id: entityId('warehouse', uid(11)), name: '一店', hallId: entityId('hall', uid(2)), hallName: '一店', enabled: true, hallEnabled: true, hasNonzeroInventory: false };
  const product = { id: entityId('product', uid(12)), code: 'A001', name: '衬衫', retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' as const, sizeGroupId: entityId('sizeGroup', uid(13)) };
  const sku = { id: entityId('sku', uid(20)), skuCode: 'NJNEW-001', productId: product.id, productCode: product.code, productName: product.name, colorId: entityId('color', uid(14)), colorName: '白', fitId: entityId('fit', uid(15)), fitName: '标准', sizeId: entityId('size', uid(16)), sizeName: '170/M', sizeGroupId: product.sizeGroupId, barcodeAvailability: 'UNAVAILABLE' as const };
  const transferId = uid(300), lineId = uid(301);

  const buildSession = (fetchImpl: typeof fetch) => {
    const scope = new ReadScope(identity, 'test-transfer-new', null, () => {});
    const reader = {
      readTransferWarehouses: async () => ({ items: [from, to], page: 1, pageSize: 20 as const, exactTotal: 2n }),
      readProducts: async () => ({ items: [product], page: 1, pageSize: 20 as const, exactTotal: 1n }),
      readProductSkus: async () => ({ items: [sku], page: 1, pageSize: 20 as const, exactTotal: 1n }),
    };
    const proposal = new TransferProposalSession(scope, reader);
    let submitted = 0;
    const workspace = new TransferCommandWorkspace({
      scope,
      client: {
        execute: async () => { submitted++; return { operationId: entityId('operation', uid(400)), transferId: entityId('transfer', transferId), version: version(1), status: 'DRAFT' as const, ledgerEntryIds: [] }; },
        receipt: async () => { throw new Error('unused'); },
      },
      reader: { readDetail: async () => { throw new Error('unused'); } },
      newRequestKey: () => `req-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      onAccessFailure: () => {},
    });
    const session = new TransferNewDocumentSession({
      scope, proposal, workspace,
      preparation: createTransferPreparationHttpClient({ origin: 'https://erp.example', basePath: '/api', fetch: fetchImpl }),
    });
    return { scope, proposal, workspace, session, getSubmitted: () => submitted };
  };

  // Case 1: null barcode succeeds cleanly without flashing progress notice into alert bar
  const h1 = buildSession(async () => jsonResponse({
    header: { id: transferId, number: 'DB-20261207-0002', businessDate: h1.proposal.getSnapshot().draft.businessDate, fromWarehouseId: from.id, toWarehouseId: to.id, note: null },
    lines: [{ id: lineId, transferId, lineNo: 1, skuId: sku.id, quantity: '1', isCurrent: true, snapshot: { productCode: product.code, productName: product.name, colorName: sku.colorName, fitName: sku.fitName, sizeName: sku.sizeName, barcode: null } }],
  }));
  await h1.proposal.openPicker('FROM'); await h1.proposal.select(from.id);
  await h1.proposal.openPicker('TO'); await h1.proposal.select(to.id);
  await h1.proposal.openPicker('PRODUCT'); await h1.proposal.select(product.id); await h1.proposal.select(sku.id);
  const preparingNotices: (string | null)[] = [];
  h1.session.subscribe(() => { if (h1.session.getSnapshot().preparing) preparingNotices.push(h1.session.getSnapshot().notice); });
  assert.equal(await h1.session.save(), true);
  assert.equal(h1.getSubmitted(), 1);
  assert.ok(preparingNotices.every(n => n === null));
  h1.scope.dispose();

  // Case 2: specific 409 error code surfaces readable warehouse reason
  const h2 = buildSession(async () => jsonResponse({ error: { code: 'WAREHOUSE_UNAVAILABLE', message: 'Transfer request rejected' } }, 409));
  await h2.proposal.openPicker('FROM'); await h2.proposal.select(from.id);
  await h2.proposal.openPicker('TO'); await h2.proposal.select(to.id);
  await h2.proposal.openPicker('PRODUCT'); await h2.proposal.select(product.id); await h2.proposal.select(sku.id);
  assert.equal(await h2.session.save(), false);
  assert.equal(h2.session.getSnapshot().notice, '所选调拨仓库已停用或不可用，请重新选择。');
  h2.scope.dispose();
});
