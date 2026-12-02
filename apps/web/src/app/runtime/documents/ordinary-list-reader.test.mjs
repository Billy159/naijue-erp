import test from 'node:test';
import assert from 'node:assert/strict';
import { ordinarySalesResponse, ordinaryTransferResponse, ordinarySalesTotalsResponse, createOrdinaryListReader } from './normal-list-reader.ts';
const filter = { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null };
const p = { filter, page: 1, pageSize: 20 }, revision = 'a'.repeat(64);
const page = { profile: 'ORDINARY_DOCUMENT_LIST_V1', page: 1, pageSize: 20, exactTotal: '0', readRevision: revision, items: [] };
test('ordinary page accepts exact page-only wire and rejects legacy or extra inline totals', () => { assert.deepEqual(ordinarySalesResponse(page, p), page); for (const extra of [{ totals: {} }, { historyCoverage: 'NOT_PUBLISHED' }, { profile: 'other' }, { readRevision: 'snapshot:1' }])
    assert.throws(() => ordinarySalesResponse({ ...page, ...extra }, p)); assert.throws(() => ordinarySalesResponse({ ...page, items: [{ dataset: 'HISTORY' }], exactTotal: '1' }, p)); });
test('transfer empty out of range page retains exact count', () => { const filter = { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null }; assert.equal(ordinaryTransferResponse({ ...page, page: 9, exactTotal: '8' }, { filter, page: 9, pageSize: 20 }).exactTotal, '8'); });
test('separate totals rejects mismatch, partial unknown and nonexact quantities', () => { const totals = { quantity: null, incomingQuantity: null, outgoingQuantity: null, grossAmount: '9007199254740993123', orderDiscount: '0', netDue: '9007199254740993123' }; const wire = { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: revision, exactTotal: '8', totals }; assert.equal(ordinarySalesTotalsResponse(wire, revision).totals.quantity, null); assert.throws(() => ordinarySalesTotalsResponse(wire, 'b'.repeat(64))); assert.throws(() => ordinarySalesTotalsResponse({ ...wire, totals: { ...totals, quantity: '0' } }, revision)); });
test('ordinary reader explicitly negotiates and totals request has no pagination', async () => { const calls = []; const reader = createOrdinaryListReader({ origin: 'https://erp.test', basePath: '', fetch: async (url, init) => { calls.push({ url, init }); return Response.json(url.endsWith('/totals/query') ? { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: revision, exactTotal: '0', totals: { quantity: '0', incomingQuantity: '0', outgoingQuantity: '0', grossAmount: '0', orderDiscount: '0', netDue: '0' } } : page); } }); const read = { parameters: p, signal: new AbortController().signal }; await reader.readSales(read); await reader.readSalesTotals({ ...read, parameters: { filter, expectedRevision: revision } }); assert.equal(new Headers(calls[0].init.headers).get('x-naijue-document-list'), 'ordinary-v1'); assert.deepEqual(Object.keys(JSON.parse(calls[1].init.body)).sort(), ['expectedRevision', 'filter']); });
test('converted old and new documents share LIVE identity and nullable ordinary fields without history routes', () => { const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0'); const row = { id: id(1), documentId: id(1), dataset: 'LIVE', batchId: null, effectiveVersion: 1, version: 1, number: 'S001', businessType: 'SALE', businessDate: '2026-10-01', hallId: id(2), salespersonId: null, customerId: id(3), warehouseId: id(4), status: 'DRAFT', grossAmount: '9007199254740993123', orderDiscount: '0', netDue: '9007199254740993123', responsibleStaffId: null, hallName: 'Hall', warehouseName: 'Warehouse', customerName: 'Customer', salespersonName: null, responsibleName: null, createdByName: null, quantity: null, incomingQuantity: null, outgoingQuantity: null, updatedAt: null, productSummary: { productCount: '0', items: [], hasMore: false }, categorySummary: { basis: 'UNKNOWN', metric: 'QUANTITY', items: [], hasMore: false, categoryCount: null } }; const wire = { ...page, exactTotal: '2', items: [row, { ...row, id: id(5), documentId: id(5), number: 'S002', businessDate: '2026-11-02' }] }; assert.equal(ordinarySalesResponse(wire, p).items[0].createdByName, null); for (const patch of [{ dataset: 'HISTORY', batchId: id(6) }, { createdLocalAt: null }, { categorySummary: { ...row.categorySummary, categoryCount: undefined } }, { effectiveVersion: 2 }])
    assert.throws(() => ordinarySalesResponse({ ...wire, items: [{ ...row, ...patch }, wire.items[1]] }, p)); });
test('both read-changed error spellings and not-ready retain authoritative status without leaking server text', async () => { for (const [status, code] of [[409, 'DOCUMENT_READ_CHANGED'], [409, 'ORDINARY_READ_CHANGED'], [503, 'NOT_READY']]) {
    const reader = createOrdinaryListReader({ origin: 'https://erp.test', basePath: '', fetch: async () => Response.json({ error: { code, message: 'private server detail' } }, { status }) });
    await assert.rejects(reader.readSales({ parameters: p, signal: new AbortController().signal }), error => error.status === status && !error.message.includes('private'));
} });
test('ordinary imported rows keep known quantities when the historical category is unknown', async () => {
    const { summary: sale } = await import('../../../sales/tests/fixtures.ts');
    const { summary: transfer, detail } = await import('../../../transfers/tests/fixtures.ts');
    const tq = { ...p, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } };
    const unknown = metric => ({ basis: 'UNKNOWN', metric, categoryCount: null, items: [], hasMore: false });
    for (const [read, parameters, source, metric] of [[ordinarySalesResponse, p, sale(), 'QUANTITY'], [ordinaryTransferResponse, tq, transfer(), 'PRODUCT_COUNT']]) {
        const row = { ...source, documentId: source.id, effectiveVersion: source.version, dataset: 'LIVE', batchId: null, productSummary: { productCount: '0', items: [], hasMore: false }, categorySummary: unknown(metric) };
        const wire = { ...page, exactTotal: '1', items: [row] };
        assert.ok((metric === 'QUANTITY' ? row.quantity : row.totalQuantity) != null);
        assert.deepEqual(read(wire, parameters).items[0], row);
        for (const change of [{ categoryCount: '0' }, { hasMore: true }, { basis: 'MISSING' }])
            assert.throws(() => read({ ...wire, items: [{ ...row, categorySummary: { ...row.categorySummary, ...change } }] }, parameters));
    }
    for (const categorySummary of [unknown('PRODUCT_COUNT'), { basis: 'CURRENT', metric: 'PRODUCT_COUNT', categoryCount: '1', items: [{ categoryId: '00000000-0000-0000-0000-000000000123', categoryName: '当前分类', value: '1' }], hasMore: false }]) {
        const dto = { ...detail(), stockBasis: 'CUTOFF_HISTORY', categorySummary };
        const reader = createOrdinaryListReader({ origin: 'https://erp.test', basePath: '', fetch: async (_url, init) => { assert.equal(new Headers(init.headers).get('x-naijue-document-list'), 'ordinary-v1'); return Response.json(dto); } });
        const categories = await reader.readTransferCategories({ parameters: { transferId: dto.document.header.id }, signal: new AbortController().signal });
        assert.deepEqual(categories.summary, categorySummary);
    }
});
test('sales current-category names traverse the opt-in list wire without changing historical quantity summary', async () => {
    const { summary } = await import('../../../sales/tests/fixtures.ts');
    const { documentListWire } = await import('../../../../../api/src/document-list-wire.ts');
    const source = summary(), row = { ...source, documentId: source.id, effectiveVersion: source.version, dataset: 'LIVE', batchId: null,
        quantity: null, incomingQuantity: null, outgoingQuantity: null, productSummary: { productCount: '0', items: [], hasMore: false },
        categorySummary: { basis: 'UNKNOWN', metric: 'QUANTITY', categoryCount: null, items: [], hasMore: false }, currentCategoryNames: ['西服', '长裤'] };
    const wire = { ...page, exactTotal: '1', items: [row] };
    const legacy = documentListWire(wire, 'category-v2', 'ordinary-v1', 'ordinary-v1');
    assert.equal(Object.hasOwn(legacy.items[0], 'currentCategoryNames'), false);
    const reader = createOrdinaryListReader({ origin: 'https://erp.test', basePath: '', fetch: async (_url, init) => Response.json(documentListWire(wire, 'category-v2', 'ordinary-v1', 'ordinary-v1', undefined, new Headers(init.headers).get('x-naijue-sales-list-categories'))) });
    const result = await reader.readSales({ parameters: p, signal: new AbortController().signal });
    assert.deepEqual(result.items[0].currentCategoryNames, ['西服', '长裤']);
    assert.equal(result.items[0].quantity, null);
    assert.deepEqual(result.items[0].categorySummary, row.categorySummary);
    for (const names of [null, [''], ['西服', '西服'], ['1', '2', '3', '4']])
        assert.throws(() => ordinarySalesResponse({ ...wire, items: [{ ...row, currentCategoryNames: names }] }, p));
});
