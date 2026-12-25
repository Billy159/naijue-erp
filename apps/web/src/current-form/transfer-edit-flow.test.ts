import { TransferCommandWorkspace } from '../transfers/commands/controller.ts';
import type { TransferCommandDto } from '../transfers/commands/contracts.ts';
import { detail, result, receipt } from '../transfers/commands/fixtures.test-support.ts';
import { createCurrentFormHttpReader } from './http-reader.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { entityId } from '../../../../packages/domain/src/values.ts';
import { ReadContext } from '../loading/read-scope.ts';
import { TransferProposalSession, transferProposalRowKey, type TransferProposalReader } from './transfer-proposal.ts';
import type { CurrentFormPage, CurrentFormSku, CurrentFormProduct, CurrentTransferWarehouse } from '../../../../packages/application/src/current-form-ports.ts';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const product: CurrentFormProduct = { id: entityId('product', uid(1)), code: 'SYN', name: 'Synthetic', sizeGroupId: entityId('sizeGroup', uid(2)), retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };
const y: CurrentFormSku = { id: entityId('sku', uid(3)), skuCode: 'SYN-WHITE-Y', productId: product.id, productCode: product.code, productName: product.name, colorId: entityId('color', uid(4)), colorName: '白色', fitId: entityId('fit', uid(5)), fitName: 'Y版（修身）', standardFit:false, sizeId: entityId('size', uid(6)), sizeName: '165/S', sizeGroupId: product.sizeGroupId!, barcodeAvailability: 'UNAVAILABLE' };
const a: CurrentFormSku = { ...y, id: entityId('sku', uid(7)), skuCode: 'SYN-BLUE-A', colorId: entityId('color', uid(8)), colorName: '蓝色', fitId: entityId('fit', uid(9)), fitName: '标准型（实际名称可改）', standardFit:true };
const wh = (n: number): CurrentTransferWarehouse => ({ id: entityId('warehouse', uid(n)), name: 'SYN warehouse', hallId: entityId('hall', uid(12)), hallName: 'SYN hall', enabled: true, hallEnabled: true, hasNonzeroInventory: false });
const page = <T>(items: readonly T[]): CurrentFormPage<T> => ({ page: 1, pageSize: 20, exactTotal: BigInt(items.length), items });
function setup(skus:readonly CurrentFormSku[]=[y,a],readSkus?:TransferProposalReader['readProductSkus']) {
 const context = new ReadContext({ accountId: uid(99), sessionRevision: 'test', permissionRevision: 'test' }), scope = context.createScope('transfer-edit');
 const reader: TransferProposalReader={readProducts:async()=>page([product]),readProductSkus:readSkus??(async()=>page(skus)),
  readTransferWarehouses:async()=>page([wh(10),wh(11)]),readFits:async()=>assert.fail('default fit never reads dictionary')};
 return {session:new TransferProposalSession(scope,reader),context};
}
async function selectProduct(session: TransferProposalSession) { await session.openPicker('PRODUCT'); assert.equal(await session.selectPendingProduct(product.id), true); }
function seed(session: TransferProposalSession) { assert.equal(session.initializeFromSaved({ businessDate: '2026-10-31', note: 'SYN saved', from: wh(10), to: wh(11), lines: [{ sku: y, product, quantity: '1', existingLineId: uid(80) }] }), true); }

test('fit is selectable before color; selecting color never clears an explicit fit', async () => {
  const { session } = setup(); await selectProduct(session);
  assert.equal(session.getSnapshot().pending.color === null, true);
  assert.equal(session.selectPendingSpec('fit', y.fitId), true);
  assert.equal(session.selectPendingSpec('color', a.colorId), true);
  assert.equal(session.getSnapshot().pending.fit?.id, y.fitId);
  // Choosing independent axes never fabricates a SKU or accepts a mismatched genuine SKU.
  assert.equal(session.setPendingQuantity(a.id, '2'), false);
  assert.equal(session.getSnapshot().draft.lines.length, 0, 'independent selections create no draft line'); session.dispose();
});
test('transfer defaults from current SKU markers, not display labels or dictionary',async()=>{
 const {session}=setup();await selectProduct(session);
 assert.equal(session.getSnapshot().pending.color,null);
 assert.equal(session.getSnapshot().pending.fit,null);
 assert.ok(session.selectPendingSpec('color',a.colorId));
 assert.equal(session.getSnapshot().pending.fit?.id,a.fitId);
 assert.ok(session.setPendingQuantity(a.id,'2'));session.dispose();
});
test('missing, contradictory, and ambiguous SKU markers never guess a default',async()=>{
 const other={...y,id:entityId('sku',uid(13)),colorId:a.colorId};
 const {standardFit: _marker,...unknownA}=a;
 for(const skus of [[unknownA,other],[{...a,standardFit:false},other],[a,{...other,standardFit:true}],
  [a,{...other,fitId:a.fitId,sizeId:entityId('size',uid(18)),standardFit:false}]]){
  const {session}=setup(skus);await selectProduct(session);assert.ok(session.selectPendingSpec('color',a.colorId));
  assert.equal(session.getSnapshot().pending.fit,null);
  assert.ok(session.selectPendingSpec('fit',a.fitId));session.dispose();
 }
});
test('existing Y replacement never invokes fresh A default, cancel restores clean original draft', async () => {
  const { session } = setup(); seed(session); const original = session.getSnapshot().draft;
  assert.equal(session.beginReplacement(transferProposalRowKey(y)), true); await new Promise<void>(r => setImmediate(r));
  assert.equal(session.getSnapshot().pending.fit?.id, y.fitId);
  session.cancelReplacement(); assert.equal(session.getSnapshot().draft === original, true); assert.equal(session.getSnapshot().dirty, false); session.dispose();
});
test('cancel preserves preexisting header edits and draft edits made during replacement', () => {
  const { session } = setup(); seed(session); session.setHeader({ note: 'SYN user note' });
  assert.equal(session.beginReplacement(transferProposalRowKey(y)), true); session.setQuantity(y.id, '3'); session.cancelReplacement();
  assert.equal(session.getSnapshot().draft.note, 'SYN user note'); assert.equal(session.getSnapshot().draft.lines[0]!.quantity, '3'); assert.equal(session.getSnapshot().dirty, true); session.dispose();
});
test('late product SKU result after permission invalidation cannot restore a draft',async()=>{
 let started!:()=>void,finish!:(value:CurrentFormPage<CurrentFormSku>)=>void;
 const waiting=new Promise<void>(r=>{started=r;});
 const {session,context}=setup([y,a],async()=>new Promise(resolve=>{finish=resolve;started();}));
 await session.openPicker('PRODUCT');const pending=session.selectPendingProduct(product.id);
 await Promise.race([waiting,pending.then(()=>assert.fail('expected current SKU request'))]);
 context.clear();finish(page([y,a]));await pending;
 assert.equal(session.getSnapshot().disposed,true);
 assert.equal(session.getSnapshot().pending.fit,null);assert.equal(session.getSnapshot().pending.product,null);
});

test('an active clean replacement still requires explicit reset/cancel discard', () => {
  const { session } = setup(); seed(session); const original = session.getSnapshot().draft;
  assert.equal(session.beginReplacement(transferProposalRowKey(y)), true); assert.equal(session.getSnapshot().dirty, false);
  assert.equal(session.reset(), false); assert.equal(session.cancel(), false); assert.equal(session.getSnapshot().draft === original, true); assert.equal(session.getSnapshot().replacement !== null, true, 'replacement remains active');
  session.cancelReplacement(); assert.equal(session.getSnapshot().dirty, false); session.dispose();
});

test('fresh transfer rechecks automatically selected A when a color only has Y', async () => {
  const { session } = setup();
  await selectProduct(session);
  assert.equal(session.getSnapshot().pending.fit, null);
  assert.ok(session.selectPendingSpec('color', a.colorId));
  assert.equal(session.getSnapshot().pending.fit?.id, a.fitId);
  assert.equal(session.selectPendingSpec('color', y.colorId), true);
  assert.equal(session.getSnapshot().pending.fit, null);
  assert.equal(session.selectPendingSpec('color', a.colorId), true);
  assert.equal(session.getSnapshot().pending.fit?.id, a.fitId);
  session.dispose();
});

test('transfer fits resolve per color and explicit choices and quantities stay untouched',async()=>{
 const black={...a,id:entityId('sku',uid(21)),colorId:entityId('color',uid(22)),fitId:entityId('fit',uid(23))};
 const ambiguous={...black,id:entityId('sku',uid(24)),colorId:entityId('color',uid(25))};
 const ambiguous5={...a,id:entityId('sku',uid(26)),colorId:ambiguous.colorId};
 const {session}=setup([y,a,black,ambiguous,ambiguous5]);
 try{
  await selectProduct(session);
  for(const [colorId,fitId] of [[a.colorId,a.fitId],[ambiguous.colorId,null],[y.colorId,null],[black.colorId,black.fitId]] as const){
   assert.ok(session.selectPendingSpec('color',colorId));assert.equal(session.getSnapshot().pending.fit?.id??null,fitId);
   assert.equal(session.getSnapshot().draft.lines.length,0);
  }
  assert.ok(session.selectPendingSpec('fit',black.fitId));assert.ok(session.selectPendingSpec('color',black.colorId));
  assert.equal(session.getSnapshot().pending.defaultFit,null);
  assert.ok(session.setPendingQuantity(black.id,'2'));assert.equal(session.selectPendingSpec('color',a.colorId),false);
 }finally{session.dispose();}
});

test('ordinary SKU edit keeps original pointers, ignores reverted changes and cancels edits before dispatch', async () => {
  const saved = detail(), { header, lines } = saved.document;
  const scope = new ReadContext({ accountId: uid(99), sessionRevision: '1', permissionRevision: '1' }).createScope('edit-save');
  const sent: TransferCommandDto[] = [];
  let sequence = 0;
  const workspace = new TransferCommandWorkspace({
    scope, reader: { readDetail: async () => saved },
    existingReader: {
      ...createCurrentFormHttpReader({ origin: 'https://synthetic.test', basePath: '/api', fetch: async () => assert.fail('unexpected request') }),
      readSavedEditSkuBatch: async () => ({
        version: 1, products: [{ state: 'ELIGIBLE', productId: product.id, sizeGroupId: product.sizeGroupId! }],
        skus: lines.map((line, i) => ({ ...y, id: line.skuId, sizeId: entityId('size', uid(50 + i)) })),
      }),
    },
    client: { execute: async command => { sent.push(command); return result(command); }, receipt: async command => receipt(command) },
    newRequestKey: () => 'edit-' + ++sequence, onAccessFailure: () => assert.fail(),
  });
  try {
    assert.ok(await workspace.openExisting(header.id));
    const model = workspace.prepareExistingDocument();
    assert.ok(model);
    await model.initialize();
    const proposal = model.getSnapshot().proposal;
    assert.ok(proposal);
    const line = lines[1]!;
    proposal.setQuantity(line.skuId, '3');
    proposal.setQuantity(line.skuId, line.quantity);
    assert.equal(await workspace.submit('SAVE'), false);
    assert.equal(model.getSnapshot().notice, '内容未改变，无需保存。');
    proposal.setQuantity(line.skuId, '3');
    const pending = workspace.submit('SAVE');
    proposal.setQuantity(line.skuId, '4');
    assert.equal(await pending, false);
    assert.equal(sent.length, 0);
    assert.ok(await workspace.submit('SAVE'));
    assert.equal(sent.length, 1);
    const command = sent[0]!;
    assert.ok(command.action === 'SAVE' && 'proposal' in command);
    assert.equal(command.expectedVersion, header.version);
    assert.equal(command.proposal.transferId, header.id);
    assert.deepEqual(command.proposal.lines, lines.map(row => ({
      existingLineId: row.id, skuId: row.skuId, quantity: row === line ? '4' : row.quantity,
    })));
  } finally { workspace.dispose(); scope.dispose(); }
});
