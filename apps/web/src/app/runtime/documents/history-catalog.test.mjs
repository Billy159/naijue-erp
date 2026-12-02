import test from 'node:test';
import assert from 'node:assert/strict';
import { historyDetailResponse, createHistoryReader, collectHistoryDocument } from './history-reader.ts';
import { historicalTransferProjection, HistoryTransferModel } from './history-transfer-model.ts';
import { ReadScope } from '../../../loading/read-scope.ts';
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const target = { kind: 'transfers', batchId: id(2), documentId: id(1), effectiveVersion: 1 };
const header = { dataset: 'HISTORY', kind: 'transfers', batchId: id(2), documentId: id(1), version: 1, number: '原调拨001', businessDate: null, sourceStatus: 'DRAFT', note: null, createdBy: { state: 'UNKNOWN', staffId: null }, approvedBy: { state: 'UNKNOWN', staffId: null }, responsibleStaffId: null, responsibleName: null, createdHallId: null, createdHallProvenance: 'UNKNOWN', createdLocalAt: null, updatedLocalAt: null, approvedLocalAt: null, createdInstant: null, updatedInstant: null, approvedInstant: null, fromWarehouseId: id(3), toWarehouseId: id(4) };
const line = (n, sku = 10) => ({ id: id(100 + n), lineNo: n, skuId: id(sku), quantity: '1', productCodeSnapshot: '相同款号', productNameSnapshot: '相同名称', colorNameSnapshot: '原颜色', fitNameSnapshot: '原版型', sizeNameSnapshot: '原尺码', barcodeSnapshot: null });
const group = { groupId: id(50), name: '原尺码组快照', sizes: [{ sizeId: id(60), name: '165/S', displayOrder: 0 }, { sizeId: id(61), name: '170/M', displayOrder: 1 }] };
const coordinate = (row, product = 20, size = 60) => ({ lineId: row.id, skuId: row.skuId, identity: { state: 'BOUND', productId: id(product), colorId: id(30), fitId: id(40), sizeId: id(size) }, sourceGroup: { state: 'BOUND', groupId: id(50) } });
const lines = [line(1), line(2, 11), line(3), line(4, 12), line(5, 13)], catalog = { basis: 'PUBLISHED_SOURCE_SKU_IDENTITY_V1', items: [coordinate(lines[0]), coordinate(lines[1], 20, 61), coordinate(lines[2]), coordinate(lines[3], 21), { lineId: lines[4].id, skuId: lines[4].skuId, identity: { state: 'UNKNOWN' }, sourceGroup: { state: 'UNKNOWN' } }], groups: [group] };
const query = { documentId: id(1), linePage: 1, linePageSize: 20, settlementPage: 1, settlementPageSize: 20 };
const detail = (extra = {}) => ({ dataset: 'HISTORY', kind: 'transfers', document: header, lines: { page: 1, pageSize: 20, total: '5', items: lines }, settlements: { page: 1, pageSize: 20, total: '0', items: [] }, ...extra });
test('source identity drives matrix lanes: repeated original lines and equal names never collapse identity', () => { const data = historyDetailResponse(detail({ lineCatalog: catalog }), target, query), projection = historicalTransferProjection({ lines: data.lines.items, lineCatalog: data.lineCatalog }); assert.equal(projection.state, 'PARTIAL'); assert.equal(projection.productCount, null); assert.equal(projection.unknown[0].id, lines[4].id); const rows = projection.sections[0].rows; assert.equal(rows.length, 3); assert.equal(rows[0].cells.size, 2); assert.equal(rows[1].cells.get(id(60)).id, lines[2].id); assert.equal(rows[2].productId, id(21)); assert.deepEqual(rows.flatMap(row => [...row.cells.values()].map(line => line.id)).sort(), lines.slice(0, 4).map(line => line.id).sort()); });
test('absent catalog is UNAVAILABLE; mismatched line/order, group membership and extra claims are rejected', () => { const old = historyDetailResponse(detail(), target, query); assert.equal(old.lineCatalog, undefined); assert.equal(historicalTransferProjection({ lines: old.lines.items }).state, 'UNAVAILABLE'); for (const mutate of [copy => copy.items.reverse(), copy => copy.items[0].lineId = id(999), copy => copy.items[0].identity.sizeId = id(999), copy => copy.groups.push(structuredClone(group)), copy => copy.items[0].identity.role = 'ADMIN']) {
    const copy = structuredClone(catalog);
    mutate(copy);
    assert.throws(() => historyDetailResponse(detail({ lineCatalog: copy }), target, query));
} });
test('full model emits original-line v16 patches only, retains invalid input and never modifies creator or adds SKU authority', () => { const scope = new ReadScope({ accountId: id(90), sessionRevision: '1', permissionRevision: '1' }, 'history-model', id(1), () => { }), source = { document: header, lines, settlements: [], lineCatalog: catalog }, model = new HistoryTransferModel(scope, source); model.setQuantity(lines[2].id, '9007199254740993'); model.selectResponsible({ id: id(80), name: '已选员工' }); model.selectWarehouse('FROM', { id: id(7), name: '已选调出仓' }); model.setDate('2026-10-25'); const command = model.command('修正原行', () => id(99)); assert.deepEqual(command.lines, [{ lineId: lines[2].id, quantity: '9007199254740993' }]); assert.deepEqual(command.header, { businessDate: '2026-10-25', fromWarehouseId: id(7), responsibleStaffId: id(80) }); assert.equal(command.expectedVersion, 1); assert.equal(model.getSnapshot().complete.document.createdBy.staffId, null); assert.equal(header.responsibleStaffId, null); assert.equal('skuId' in command.lines[0], false); model.setQuantity(lines[0].id, '1.5'); assert.equal(model.command('原行', () => id(98)), null); assert.equal(model.getSnapshot().input.quantities[lines[0].id], '1.5'); scope.dispose(); assert.equal(model.getSnapshot().complete, null); assert.equal(model.total(), null); });
test('complete edit capture accumulates source groups and refuses cross-page group contradictions', async () => { for (const conflict of [false, true]) {
    const scope = new ReadScope({ accountId: id(90), sessionRevision: '1', permissionRevision: '1' }, 'catalog-pages', id(1), () => { });
    let calls = 0;
    const reader = createHistoryReader({ origin: 'https://erp.local', basePath: '/api', fetch: async (_url, init) => { calls++; const q = JSON.parse(init.body), pageLines = Array.from({ length: q.linePage === 1 ? 200 : 1 }, (_, index) => line((q.linePage - 1) * 200 + index + 1)); return Response.json({ dataset: 'HISTORY', kind: 'transfers', document: header, lines: { page: q.linePage, pageSize: 200, total: '201', items: pageLines }, settlements: { page: 1, pageSize: 200, total: '0', items: [] }, lineCatalog: { basis: 'PUBLISHED_SOURCE_SKU_IDENTITY_V1', items: pageLines.map(row => coordinate(row)), groups: [{ ...group, name: conflict && q.linePage === 2 ? '矛盾快照' : group.name }] } }); } }), work = collectHistoryDocument(reader, target, { parameters: { documentId: id(1), linePage: 1, linePageSize: 200, settlementPage: 1, settlementPageSize: 200 }, signal: scope.signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: id(1) });
    if (conflict)
        await assert.rejects(work, /快照/);
    else {
        const result = await work;
        assert.equal(result.lineCatalog.items.length, 201);
        assert.equal(result.lineCatalog.groups.length, 1);
        assert.equal(historicalTransferProjection(result).sections[0].rows.length, 201);
    }
    assert.equal(calls, 2);
    scope.dispose();
} });
const revision = id(700), revision2 = id(701);
function v2Catalog(rows) { return { basis: 'HISTORY_EFFECTIVE_SKU_IDENTITY_V2', items: rows.map((row, index) => ({ ...coordinate(row), sourceGroup: { state: 'UNKNOWN' }, origin: { kind: 'REVISION', createdRevisionId: index === 2 ? revision2 : revision }, currentGroup: { state: 'BOUND', revisionId: index === 2 ? revision2 : revision, groupId: group.groupId } })), groups: [], currentGroups: [{ ...structuredClone(group), revisionId: revision }, { ...structuredClone(group), revisionId: revision2, name: '下一修订同ID完整快照' }] }; }
test('V2 distinguishes revision group snapshots and repeated SKU lanes, rejects false source/current claims', () => {
    const rows = lines.slice(0, 3), v2 = v2Catalog(rows), payload = { ...detail(), lines: { page: 1, pageSize: 20, total: '3', items: rows }, lineCatalog: v2 };
    const parsed = historyDetailResponse(payload, target, query), projection = historicalTransferProjection({ lines: parsed.lines.items, lineCatalog: parsed.lineCatalog });
    assert.equal(projection.sections.length, 2);
    assert.equal(projection.sections[0].origin, 'REVISION');
    assert.equal(projection.sections[0].group.name, group.name);
    assert.equal(projection.sections[1].group.name, '下一修订同ID完整快照');
    assert.equal(projection.sections[0].rows.length, 2);
    assert.notEqual(projection.sections[0].rows[0].key, projection.sections[0].rows[1].key);
    for (const mutate of [v => v.items[0].sourceGroup = { state: 'BOUND', groupId: group.groupId }, v => v.items[0].currentGroup.revisionId = revision2, v => v.currentGroups[0].sizes = [], v => v.currentGroups.reverse(), v => v.currentGroups.push(structuredClone(v.currentGroups[0])), v => v.items[0].origin.sourceLineId = id(1), v => v.items[0].identity = { state: 'UNKNOWN' }, v => v.currentGroups.splice(0, 1)]) {
        const invalid = structuredClone(v2);
        mutate(invalid);
        assert.throws(() => historyDetailResponse({ ...payload, lineCatalog: invalid }, target, query));
    }
});
test('draft note preserves omitted/null/empty and lineSet emits independent exact pointers without client effective IDs', () => {
    const scope = new ReadScope({ accountId: id(90), sessionRevision: '1', permissionRevision: '1' }, 'line-set', id(1), () => { }), model = new HistoryTransferModel(scope, { document: { ...header, note: '原备注' }, lines: lines.slice(0, 2), settlements: [], lineCatalog: { ...catalog, items: catalog.items.slice(0, 2) } });
    model.setQuantity(lines[0].id, '-3');
    let command = model.command('旧数量路径', () => id(901));
    assert.equal(command.lines[0].quantity, '-3');
    assert.equal(command.header, undefined);
    assert.equal(command.lineSet, undefined);
    model.setNote('');
    command = model.command('显式空串', () => id(902));
    assert.equal(command.header.note, '');
    model.setNote(null);
    assert.equal(model.command('清空', () => id(903)).header.note, null);
    const sku = { id: id(500), productId: id(20), productCode: '真实候选', productName: '当前名称', colorId: id(30), colorName: '当前颜色', fitId: id(40), fitName: '当前版型', sizeId: id(60), sizeName: '165/S', sizeGroupId: id(50), skuCode: 'real-sku', barcodeAvailability: 'UNAVAILABLE' }, nativeGroup = { id: id(50), name: '当前完整组', sizes: group.sizes.map(size => ({ id: size.sizeId, name: size.name, displayOrder: size.displayOrder })) };
    assert.equal(model.addLine(sku, nativeGroup), true);
    const a = model.lines.at(-1).key;
    assert.equal(model.addLine(sku, nativeGroup), true);
    const b = model.lines.at(-1).key;
    assert.notEqual(a, b);
    model.setQuantity(a, '2');
    model.setQuantity(b, '3');
    assert.equal(model.command('负原行不得归零', () => id(904)), null);
    assert.equal(model.getSnapshot().input.quantities[lines[0].id], '-3');
    model.removeLine(lines[0].id);
    assert.equal(model.addLine(sku, nativeGroup, lines[1].id), true);
    model.setQuantity(lines[1].id, '4');
    command = model.command('新增移除替换', () => id(905));
    assert.deepEqual(command.lines, []);
    assert.deepEqual(command.lineSet, [{ lineId: lines[1].id, skuId: sku.id, quantity: '4' }, { lineId: null, skuId: sku.id, quantity: '2' }, { lineId: null, skuId: sku.id, quantity: '3' }]);
    assert.equal(model.total(), '9');
    assert.equal(model.productCount(), 1);
    assert.equal(command.lineSet.some(row => Object.hasOwn(row, 'snapshot')), false);
    assert.equal(model.getSnapshot().complete.lines.length, 2);
    model.setQuantity(a, '1.5');
    assert.equal(model.command('输入未完成', () => id(906)), null);
    assert.equal(model.getSnapshot().input.quantities[a], '1.5');
    assert.equal(model.lines.length, 3);
    scope.dispose();
    for (const sourceStatus of ['APPROVED', 'VOID']) {
        const s = new ReadScope({ accountId: id(90), sessionRevision: '1', permissionRevision: '1' }, 'not-draft', id(1), () => { }), m = new HistoryTransferModel(s, { document: { ...header, sourceStatus }, lines: [lines[0]], settlements: [] });
        assert.equal(m.setNote('禁止'), false);
        assert.equal(m.addLine(sku, nativeGroup), false);
        assert.equal(m.removeLine(lines[0].id), false);
        m.setQuantity(lines[0].id, '-2');
        assert.equal(m.command('旧数量合同', () => id(907)).lineSet, undefined);
        s.dispose();
    }
});
test('V2 complete edit capture keeps full200 rows and distinct revision snapshots; over-budget or conflicting groups never enable edit', async () => {
    for (const invalid of ['none', 'duplicate', 'over-budget']) {
        const scope = new ReadScope({ accountId: id(90), sessionRevision: '1', permissionRevision: '1' }, 'v2-full', id(1), () => { });
        const reader = createHistoryReader({ origin: 'https://erp.local', basePath: '/api', fetch: async (_url, init) => { const q = JSON.parse(init.body), pageLines = Array.from({ length: 200 }, (_, i) => line(i + 1)), v2 = v2Catalog(pageLines); if (invalid === 'duplicate')
                v2.currentGroups.push(structuredClone(v2.currentGroups[0])); return Response.json({ dataset: 'HISTORY', kind: 'transfers', document: header, lines: { page: q.linePage, pageSize: 200, total: invalid === 'over-budget' ? '201' : '200', items: pageLines }, settlements: { page: 1, pageSize: 200, total: '0', items: [] }, lineCatalog: v2 }); } });
        const work = collectHistoryDocument(reader, target, { parameters: query, signal: scope.signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: id(1) });
        if (invalid !== 'none')
            await assert.rejects(work);
        else {
            const result = await work;
            assert.equal(result.lineCatalog.basis, 'HISTORY_EFFECTIVE_SKU_IDENTITY_V2');
            assert.equal(result.lineCatalog.items.length, 200);
            assert.equal(result.lineCatalog.currentGroups.length, 2);
            assert.equal(historicalTransferProjection(result).sections.length, 2);
        }
        scope.dispose();
    }
});
test('V2 SOURCE origin must reference the exact effective source line ID', () => {
    const row = lines[0], source = { basis: 'HISTORY_EFFECTIVE_SKU_IDENTITY_V2', items: [{ ...coordinate(row), origin: { kind: 'SOURCE', sourceLineId: row.id }, currentGroup: { state: 'UNKNOWN' } }], groups: [group], currentGroups: [] }, payload = { ...detail(), lines: { page: 1, pageSize: 20, total: '1', items: [row] }, lineCatalog: source };
    assert.equal(historyDetailResponse(payload, target, query).lineCatalog.items[0].origin.sourceLineId, row.id);
    const contradictory = structuredClone(payload);
    contradictory.lineCatalog.items[0].origin.sourceLineId = id(999);
    assert.throws(() => historyDetailResponse(contradictory, target, query));
});
