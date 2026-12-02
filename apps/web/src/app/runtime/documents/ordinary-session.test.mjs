import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplicaSalesSession } from './sales-session.ts';
import { createReplicaTransferSession } from './transfers-session.ts';
import { ReadContext } from '../../../loading/read-scope.ts';
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
function setup(factory, fetch) { const reads = new ReadContext({ accountId: id(30), sessionRevision: '1', permissionRevision: '1' }); const runtime = { auth: { getSnapshot: () => ({ principal: { accountId: id(30), role: 'ADMIN', hallId: null } }) }, reads, http: { origin: 'https://erp.local', basePath: '/api', fetch }, onAccessFailure: () => { } }; return factory(runtime, { instanceId: 'ordinary-test', newRequestKey: () => id(99), documentListProfile: 'source-confirmed-ordinary-documents-v1' }); }
for (const [kind, factory] of [['sales', createReplicaSalesSession], ['transfers', createReplicaTransferSession]]) {
    test(`${kind}: explicit ordinary mode is inert and refuses history ownership`, async () => { let calls = 0; const session = setup(factory, async () => { calls++; throw Error('unexpected'); }); assert.equal(session.ordinary, true); await assert.rejects(session.historyOwner({ kind, batchId: id(1), documentId: id(2), effectiveVersion: 1 })); assert.equal(calls, 0); assert.equal(session.historyOwners.size, 0); session.dispose(); });
}
import { detail as transferDetail, result as transferResult } from '../../../transfers/commands/fixtures.test-support.ts';
test('transfer committed mutation keeps list refresh pending despite failed detail refresh and cancels old page', async () => {
    const revision = 'a'.repeat(64), filter = { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null };
    let detailReads = 0, pageReads = 0, finishOldPage;
    const wire = { profile: 'ORDINARY_DOCUMENT_LIST_V1', readRevision: revision, page: 1, pageSize: 20, exactTotal: '0', items: [] };
    const session = setup(createReplicaTransferSession, async (url, init) => {
        if (url.endsWith('/transfers/commands'))
            return Response.json(transferResult(JSON.parse(init.body)));
        if (url.endsWith('/transfers/detail/query')) {
            if (++detailReads > 1)
                throw Error('refresh failed');
            return Response.json(transferDetail());
        }
        assert.ok(url.endsWith('/transfers/query'), url);
        if (++pageReads === 2)
            return new Promise(resolve => { finishOldPage = () => resolve(Response.json(wire)); });
        return Response.json(wire);
    });
    await session.list.run({ filter, page: 1, pageSize: 20 });
    assert.equal(session.needsListRefresh, false);
    await session.workspace.openExisting(id(1));
    const oldPage = session.list.run({ filter, page: 1, pageSize: 20 });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(await session.workspace.submit('APPROVE'), true);
    assert.equal(session.needsListRefresh, true);
    assert.equal(await session.workspace.readCurrent(), false);
    assert.equal(session.needsListRefresh, true);
    finishOldPage();
    assert.equal((await oldPage).status, 'discarded');
    assert.equal(session.needsListRefresh, true);
    assert.equal((await session.list.run({ filter, page: 1, pageSize: 20 })).status, 'success');
    assert.equal(session.needsListRefresh, false);
    session.dispose();
});
test('sales initial read, new filter, pagination, page size and retry never request aggregate', async () => {
    const calls = [], revision = 'a'.repeat(64);
    const session = setup(createReplicaSalesSession, async (url, init) => {
        assert.ok(url.endsWith('/sales/query'), url);
        assert.equal(new Headers(init.headers).get('x-naijue-document-list'), 'ordinary-v1');
        const body = JSON.parse(init.body);
        calls.push(body);
        if (calls.length === 4)
            throw Error('synthetic page read failure');
        return Response.json({ profile: 'ORDINARY_DOCUMENT_LIST_V1', readRevision: revision, page: body.page, pageSize: body.pageSize, exactTotal: '0', items: [] });
    });
    const filter = { startDate: null, endDate: null, statuses: [], number: null, businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [] };
    const inputs = [{ filter, page: 1, pageSize: 20 }, { filter: { ...filter, number: 'XS-1' }, page: 1, pageSize: 20 }, { filter, page: 2, pageSize: 20 }, { filter, page: 1, pageSize: 50 }];
    const list = session.list.list;
    try {
        for (const input of inputs.slice(0, -1))
            assert.equal((await list.run(input)).status, 'success');
        const last = inputs.at(-1);
        assert.equal((await list.run(last)).status, 'error');
        assert.equal((await list.run(list.getSnapshot().request.parameters)).status, 'success');
        assert.deepEqual(calls, [...inputs, last]);
    }
    finally {
        session.dispose();
    }
});
test('transfer initial read, filter, paging and page size never request aggregate', async () => {
    const calls = [], revision = 'a'.repeat(64);
    const session = setup(createReplicaTransferSession, async (url, init) => {
        assert.ok(url.endsWith('/transfers/query'), url);
        const body = JSON.parse(init.body);
        calls.push(body);
        return Response.json({ profile: 'ORDINARY_DOCUMENT_LIST_V1', readRevision: revision, page: body.page, pageSize: body.pageSize, exactTotal: '0', items: [] });
    });
    const filter = { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null };
    const inputs = [{ filter, page: 1, pageSize: 20 }, { filter: { ...filter, number: 'AL-1' }, page: 1, pageSize: 20 }, { filter: { ...filter, number: 'AL-1' }, page: 2, pageSize: 20 }, { filter, page: 1, pageSize: 50 }];
    try {
        for (const input of inputs)
            assert.equal((await session.list.run(input)).status, 'success');
        assert.deepEqual(calls, inputs);
    }
    finally {
        session.dispose();
    }
});
test('ordinary sales editor opening sends edit-v1; view and output keep separate reads', async () => {
    const { detail } = await import('../../../sales/commands/fixtures.test-support.ts');
    const seen = [];
    const session = setup(createReplicaSalesSession, async (url, init) => {
        assert.ok(url.endsWith('/sales/detail/query'), url);
        seen.push(new Headers(init.headers).get('x-naijue-sales-detail'));
        return Response.json({ ...detail('DRAFT'), stockBasis: 'CUTOFF_HISTORY' });
    });
    try {
        assert.equal(await session.editor.openExisting(id(1)), true);
        assert.equal(session.editor.getSnapshot().command.editor.detail.stockBasis, 'CUTOFF_HISTORY');
        assert.equal(session.editor.editable, true);
        const read = { parameters: { salesId: id(1) }, signal: session.scope.signal, identity: session.scope.identity, routeInstanceId: session.scope.routeInstanceId, entityId: id(1) };
        await session.readViewDetail(read);
        await session.reader.readDetail(read);
        assert.deepEqual(seen, ['edit-v1', 'view-v1', null]);
    }
    finally {
        session.dispose();
    }
});
