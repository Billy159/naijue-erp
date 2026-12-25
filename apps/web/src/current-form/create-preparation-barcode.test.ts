import { createTransferCommandHttpClient } from '../transfers/commands/http-client.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { entityId } from '../../../../packages/domain/src/values.ts';
import { ReadScope } from '../loading/read-scope.ts';
import { TransferNewDocumentSession } from './transfer-create.ts';
import { TransferProposalSession } from './transfer-proposal.ts';
import { TransferCommandWorkspace } from '../transfers/commands/controller.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const identity = Object.freeze({ accountId: entityId('account', uid(1)), sessionRevision: '1', permissionRevision: '1' });
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('TransferNewDocumentSession saves draft with null barcode and surfaces specific server error codes', async () => {
  const from = { id: entityId('warehouse', uid(10)), name: '总仓', hallId: entityId('hall', uid(1)), hallName: '总部', enabled: true, hallEnabled: true, hasNonzeroInventory: false };
  const to = { id: entityId('warehouse', uid(11)), name: '一店', hallId: entityId('hall', uid(2)), hallName: '一店', enabled: true, hallEnabled: true, hasNonzeroInventory: false };
  const product = { id: entityId('product', uid(12)), code: 'A001', name: '衬衫', retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' as const, sizeGroupId: entityId('sizeGroup', uid(13)) };
  const sku = { id: entityId('sku', uid(20)), skuCode: 'NJNEW-001', productId: product.id, productCode: product.code, productName: product.name, colorId: entityId('color', uid(14)), colorName: '白', fitId: entityId('fit', uid(15)), fitName: '标准', sizeId: entityId('size', uid(16)), sizeName: '170/M', sizeGroupId: product.sizeGroupId, barcodeAvailability: 'UNAVAILABLE' as const };
  const transferId = uid(300);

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
      client: createTransferCommandHttpClient({
        origin: 'https://erp.example', basePath: '/api',
        fetch: async (url, init) => {
          submitted++;
          assert.equal(String(url), 'https://erp.example/api/transfers/commands');
          const body = JSON.parse(String(init?.body));
          assert.equal(body.action, 'SAVE');
          assert.deepEqual(body.proposal.lines, [{ existingLineId: null, skuId: sku.id, quantity: '1' }]);
          return fetchImpl(url, init);
        },
      }),
      reader: { readDetail: async () => { throw new Error('unused'); } },
      newRequestKey: () => `req-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      onAccessFailure: () => {},
    });
    const session = new TransferNewDocumentSession({
      scope, proposal, workspace,
    });
    return { scope, proposal, workspace, session, getSubmitted: () => submitted };
  };

  // Case 1: null barcode succeeds cleanly without flashing progress notice into alert bar
  const h1 = buildSession(async () => jsonResponse({
    operationId: uid(400), transferId, version: 1, status: 'DRAFT', ledgerEntryIds: [],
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

  for (const [status, code, message] of [
    [409, 'WAREHOUSE_UNAVAILABLE', /仓库已停用/],
    [409, 'RESPONSIBLE_STAFF_UNAVAILABLE', /负责人/],
    [409, 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', /商品规格/],
    [409, 'TRANSFER_SNAPSHOT_MISMATCH', /规格资料/],
    [409, 'INVALID_STATE', /状态已变化/],
    [413, 'TRANSFER_PAYLOAD_TOO_LARGE', /分单保存/],
    [422, 'SAME_WAREHOUSE', /仓库不能相同/],
  ] as const) {
    const h = buildSession(async () => jsonResponse({ error: { code, message: 'Transfer request rejected' } }, status));
    await h.proposal.openPicker('FROM'); await h.proposal.select(from.id);
    await h.proposal.openPicker('TO'); await h.proposal.select(to.id);
    await h.proposal.openPicker('PRODUCT'); await h.proposal.select(product.id); await h.proposal.select(sku.id);
    assert.equal(await h.session.save(), false);
    assert.equal(h.getSubmitted(), 1);
    assert.match(h.session.getSnapshot().notice ?? '', message);
    h.scope.dispose();
  }
});
