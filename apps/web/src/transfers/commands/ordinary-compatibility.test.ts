import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadContext } from '../../loading/read-scope.ts';
import { TransferCommandWorkspace } from './controller.ts';
import { detail, result, receipt } from './fixtures.test-support.ts';
import type { TransferCommandDto } from './contracts.ts';
test('ordinary transfer cutoff inventory basis does not block common editable draft; legacy stays closed', async () => { for (const ordinary of [true, false]) {
    const source = { ...detail(), stockBasis: 'CUTOFF_HISTORY' as const }, sent: TransferCommandDto[] = [];
    const scope = new ReadContext({ accountId: 'test', sessionRevision: '1', permissionRevision: '1' }).createScope('ordinary-transfer');
    const workspace = new TransferCommandWorkspace({ scope, ...(ordinary ? { documentListProfile: 'source-confirmed-ordinary-documents-v1' as const } : {}), reader: { readDetail: async () => source }, client: { execute: async (command) => { sent.push(command); return result(command); }, receipt: async (command) => receipt(command) }, newRequestKey: () => 'ordinary:transfer', onAccessFailure: () => { } });
    assert.equal(await workspace.openExisting(source.document.header.id), true);
    const draft = workspace.getSnapshot().editor?.draft;
    assert.equal(!!draft, ordinary);
    if (draft) {
        assert.equal(workspace.replaceDraft({ ...draft, header: { ...draft.header, note: 'memo' } }), true);
        assert.equal(await workspace.submit('SAVE'), true);
        assert.equal(sent[0]?.expectedVersion, 2);
    }
    else
        assert.equal(await workspace.submit('VOID'), false);
    workspace.dispose();
} });
