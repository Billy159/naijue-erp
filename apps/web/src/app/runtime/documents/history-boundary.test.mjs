import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistoryReader, collectHistoryDocument } from './history-reader.ts';
import { HistoryRevisionOwner } from './history-revision.ts';
import { ReadScope } from '../../../loading/read-scope.ts';
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const identity = { accountId: id(90), sessionRevision: '1', permissionRevision: '1' };
const scope = () => new ReadScope(identity, 'history-test', id(1), () => { });
const target = { kind: 'sales', batchId: id(2), documentId: id(1), effectiveVersion: 1 };
const header = { dataset: 'HISTORY', kind: 'sales', batchId: id(2), documentId: id(1), version: 1, number: '原001', businessDate: '2026-01-01', sourceStatus: 'APPROVED', note: null, createdBy: { state: 'UNKNOWN', staffId: null }, approvedBy: { state: 'UNRESOLVED', staffId: null }, responsibleStaffId: null, responsibleName: null, createdHallId: null, createdHallProvenance: 'UNKNOWN', createdLocalAt: null, updatedLocalAt: null, approvedLocalAt: null, createdInstant: null, updatedInstant: null, approvedInstant: null, businessType: 'SALE', hallId: id(3), customerId: id(4), warehouseId: id(5), salespersonId: null, grossAmount: '201.00', orderDiscount: '0.00', netDue: '201.00' };
const lines = Array.from({ length: 201 }, (_, index) => ({ id: id(1000 + index), lineNo: index + 1, skuId: id(6), quantity: '1', productCodeSnapshot: '00012', productNameSnapshot: null, colorNameSnapshot: null, fitNameSnapshot: null, sizeNameSnapshot: null, barcodeSnapshot: null, referencePrice: null, dealPrice: '1.00', lineAmount: '1.00', allocatedDiscount: null, isGift: null, pricingMethodSource: null, discountTenths: null, ordinaryZeroConfirmed: null }));
const context = s => ({ parameters: { documentId: id(1), linePage: 1, linePageSize: 200, settlementPage: 1, settlementPageSize: 200 }, signal: s.signal, identity: s.identity, routeInstanceId: s.routeInstanceId, entityId: id(1) });
const http = fetch => ({ origin: 'https://erp.local', basePath: '/api', fetch });
function detailFetch(calls, changed = false) { return async (url, init) => { assert.equal(url, 'https://erp.local/api/imported-history/sales/detail/query'); const q = JSON.parse(init.body); calls.push(q); assert.deepEqual(Object.keys(q).sort(), ['documentId', 'linePage', 'linePageSize', 'settlementPage', 'settlementPageSize'].sort()); return Response.json({ dataset: 'HISTORY', kind: 'sales', document: { ...header, version: changed && q.linePage === 2 ? 2 : 1 }, lines: { page: q.linePage, pageSize: q.linePageSize, total: '201', items: lines.slice((q.linePage - 1) * q.linePageSize, q.linePage * q.linePageSize) }, settlements: { page: q.settlementPage, pageSize: q.settlementPageSize, total: '0', items: [] } }); }; }
test('edit collects all 201 actual lines, preserving null gift/creator and original IDs, no grant spoof', async () => { const calls = [], s = scope(); const result = await collectHistoryDocument(createHistoryReader(http(detailFetch(calls))), target, context(s)); assert.equal(result.lines.length, 201); assert.equal(result.lines[200].id, id(1200)); assert.equal(result.lines[0].isGift, null); assert.equal(result.document.createdBy.staffId, null); assert.deepEqual(calls.map(q => q.linePage), [1, 2]); s.dispose(); });
test('mid-read version change rejects full edit model, never returns first page as complete', async () => { const calls = [], s = scope(); await assert.rejects(collectHistoryDocument(createHistoryReader(http(detailFetch(calls, true))), target, context(s)), /版本已更新/); assert.equal(calls.length, 2); s.dispose(); });
const command = () => ({ kind: 'sales', documentId: id(1), expectedVersion: 1, requestKey: 'original-history-key', reason: '修正来源数量', lines: [{ lineId: id(1000), quantity: '2' }], totals: null, settlements: [] });
const result = { operationId: id(10), dataset: 'HISTORY', kind: 'sales', documentId: id(1), revisionId: id(11), version: 2, ledgerEntryIds: [id(12)] };
test('uncertain history write locks edits and replays exact original key/body only on explicit action', async () => { const s = scope(), bodies = [], paths = []; const owner = new HistoryRevisionOwner({ scope: s, target, http: http(async (url, init) => { paths.push(url); bodies.push(init.body); if (bodies.length === 1)
        throw Error('lost response'); return Response.json(result); }), denied: () => { throw Error('unexpected denial'); } }); const input = command(); assert.equal(await owner.submit(input), false); assert.equal(owner.getSnapshot().phase, 'uncertain'); input.lines[0].quantity = '999'; assert.equal(await owner.submit(command()), false); assert.equal(bodies.length, 1); assert.equal(await owner.replayOriginal(), true); assert.equal(bodies[0], bodies[1]); assert.equal(JSON.parse(bodies[1]).lines[0].quantity, '2'); assert.ok(paths.every(path => path.endsWith('/imported-history/sales/revise'))); assert.equal(owner.getSnapshot().phase, 'committed'); assert.equal(owner.getSnapshot().receipt.version, 2); s.dispose(); assert.equal(owner.getSnapshot().command, null); });
test('bad creator payload never dispatches; rejected and uncertain HTTP outcomes remain distinct', async () => { for (const status of [400, 503]) {
    let count = 0;
    const s = scope(), owner = new HistoryRevisionOwner({ scope: s, target, http: http(async () => { count++; return Response.json({ error: { code: 'INTERNAL_ERROR' } }, { status }); }), denied: () => { throw Error('unexpected denial'); } });
    assert.equal(await owner.submit({ ...command(), header: { createdByAccountId: id(99) } }), false);
    assert.equal(count, 0);
    await owner.submit(command());
    assert.equal(count, 1);
    assert.equal(owner.getSnapshot().phase, status === 400 ? 'rejected' : 'uncertain');
    s.dispose();
} });
