import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadContext } from '../../loading/read-scope.ts';
import { SalesEditorSession } from './editor-session.ts';
import { salesDetailResponse } from '../response-validation.ts';
import { draftFromSalesDetail, validateSalesCommand, validateSalesDraft } from './validation.ts';
import { salesFormInput, compileSalesForm } from './form-model.ts';
import { detail, result, receipt, uuid } from './fixtures.test-support.ts';
import type { SalesCommandDto } from './contracts.ts';
function retained() { const base = detail(); return { ...base, stockBasis: 'CUTOFF_HISTORY' as const, document: { ...base.document, lines: base.document.lines.map(row => ({ ...row, pricingRule: null, zeroConfirmed: null, isGift: null, allocatedDiscount: null })), settlements: Array.from({ length: 16 }, (_, n) => ({ ...base.document.settlements[0]!, id: uuid(500 + n) as typeof base.document.settlements[number]['id'], lineNo: n + 1, paymentMethodId: n % 2 ? null : base.document.settlements[0]!.paymentMethodId, direction: n % 2 ? 'REFUND' as const : 'RECEIVE' as const, amount: String(90071992547409930n + BigInt(n)) })) }, settlementNames: Array.from({ length: 16 }, (_, n) => ({ ...base.settlementNames[0]!, settlementId: uuid(500 + n) as typeof base.settlementNames[number]['settlementId'] })) }; }
test('ordinary saved detail and memo compilation retain sixteen exact settlement facts including null method', () => { const source = retained(), decoded = salesDetailResponse(source, { salesId: source.document.header.id }); assert.equal(decoded.document.settlements.length, 16); const draft = draftFromSalesDetail(decoded), input = salesFormInput(draft); const compiled = compileSalesForm(draft, { ...input, note: 'memo only' }); assert.equal(compiled.ok, true); if (!compiled.ok)
    return; assert.deepEqual(compiled.draft.lines, draft.lines); assert.deepEqual(compiled.draft.settlements, draft.settlements); assert.equal(validateSalesCommand({ action: 'SAVE', requestKey: 'ordinary:16', expectedVersion: 2, draft: compiled.draft }).action, 'SAVE'); assert.throws(() => validateSalesDraft({ ...draft, settlements: Array.from({ length: 2001 }, (_, n) => ({ ...draft.settlements[0]!, id: uuid(10000 + n), lineNo: n + 1 })) }, { existingWire: true })); });
test('explicit ordinary session edits cutoff-basis memo through common SAVE while legacy stays closed', async () => { for (const ordinary of [true, false]) {
    const source = retained(), accountId = source.document.header.createdByAccountId!, scope = new ReadContext({ accountId, sessionRevision: '1', permissionRevision: '1' }).createScope('ordinary-compatibility');
    const sent: SalesCommandDto[] = [];
    const session = new SalesEditorSession({ scope, principal: { accountId, staffId: source.document.header.salespersonId!, hallId: source.document.header.hallId, loginName: 'TEST', role: 'ADMIN', authVersion: 1 }, ...(ordinary ? { documentListProfile: 'source-confirmed-ordinary-documents-v1' as const } : {}), reader: { readDetail: async () => source }, client: { execute: async (command) => { sent.push(command); return result(command); }, receipt: async (command) => receipt(command) }, newRequestKey: () => 'ordinary:save', onAccessFailure: () => { } });
    assert.equal(await session.openExisting(source.document.header.id), true);
    assert.equal(session.editable, ordinary);
    if (ordinary) {
        assert.equal(session.canUseExistingProposal, false);
        session.updateInput({ ...session.getSnapshot().input!, note: 'memo only' });
        assert.equal(await session.save(), true);
        const command = sent[0]!;
        assert.ok(command.action === 'SAVE' && 'draft' in command);
        assert.deepEqual(command.draft.settlements, source.document.settlements);
        assert.deepEqual(command.draft.lines, source.document.lines);
        assert.equal(command.draft.header.note, 'memo only');
    }
    else
        assert.equal(await session.save(), false);
    session.dispose();
} });
test('ordinary detail uses technical2000 settlement bound and rejects2001 without truncation', () => { const base = retained(); const expanded = (n: number) => ({ ...base, document: { ...base.document, settlements: Array.from({ length: n }, (_, i) => ({ ...base.document.settlements[0]!, id: uuid(10000 + i) as typeof base.document.settlements[number]['id'], lineNo: i + 1 })) }, settlementNames: Array.from({ length: n }, (_, i) => ({ ...base.settlementNames[0]!, settlementId: uuid(10000 + i) as typeof base.settlementNames[number]['settlementId'] })) }); assert.equal(salesDetailResponse(expanded(2000), { salesId: base.document.header.id }).document.settlements.length, 2000); assert.throws(() => salesDetailResponse(expanded(2001), { salesId: base.document.header.id })); });
test('unknown financial facts are never silently filled during changed quantity or method-null settlement edits', () => { const base = draftFromSalesDetail(retained()), input = salesFormInput(base); assert.equal(compileSalesForm(base, { ...input, lines: input.lines.map((row, i) => i ? row : { ...row, quantity: '-2' }) }).ok, false); assert.equal(compileSalesForm(base, { ...input, settlements: input.settlements.map((row, i) => i === 1 ? { ...row, amount: '1.00' } : row) }).ok, false); });
import { createSalesCommandHttpClient } from './http-client.ts';
import type { SalesDetailDto } from '../contracts.ts';
function balancedUnknown() { const source = retained(), due = BigInt(source.document.header.netDue); return { ...source, document: { ...source.document, settlements: source.document.settlements.map((row, index) => ({ ...row, amount: index === 15 ? (due < 0n ? -due : due).toString() : '0', direction: index === 15 ? (due < 0n ? 'REFUND' as const : 'RECEIVE' as const) : row.direction })) } }; }
function approvalHarness(source: SalesDetailDto = balancedUnknown(), ordinary = true, deny = false, pending?: Promise<Response>) { const accountId = source.document.header.createdByAccountId!, scope = new ReadContext({ accountId, sessionRevision: '1', permissionRevision: '1' }).createScope('ordinary-approve'); const requests: {
    url: string;
    body: SalesCommandDto;
}[] = []; let current = source, keys = 0; const session = new SalesEditorSession({ scope, principal: { accountId, staffId: source.document.header.salespersonId!, hallId: source.document.header.hallId, loginName: 'TEST', role: 'ADMIN', authVersion: 1 }, ...(ordinary ? { documentListProfile: 'source-confirmed-ordinary-documents-v1' as const } : {}), reader: { readDetail: async () => current }, client: createSalesCommandHttpClient({ origin: 'https://ordinary.test', basePath: '/api', fetch: async (url, init) => { const body = JSON.parse(String(init.body)) as SalesCommandDto; requests.push({ url: String(url), body }); if (pending)
            return pending; return deny ? Response.json({ error: { code: 'UNKNOWN_PRICING_FACTS', message: 'server independently refused' } }, { status: 409 }) : Response.json(result(body)); } }), newRequestKey: () => `ordinary:approval:${++keys}`, onAccessFailure: () => { } }); return { session, scope, requests, setCurrent: (value: SalesDetailDto) => { current = value; }, get keys() { return keys; } }; }
test('ordinary unknown16 stored detail APPROVE sends only formal identity/CAS/key, never invented proof or filled facts', async () => { const source = balancedUnknown(), before = structuredClone(source), h = approvalHarness(source); assert.equal(await h.session.openExisting(source.document.header.id), true); assert.equal(await h.session.submit('APPROVE'), true); assert.equal(h.requests.length, 1); assert.deepEqual(h.requests[0], { url: 'https://ordinary.test/api/sales/commands', body: { action: 'APPROVE', requestKey: 'ordinary:approval:1', expectedVersion: 2, salesId: source.document.header.id } }); assert.deepEqual(source, before); assert.deepEqual(h.session.getSnapshot().command.editor?.detail, source); h.session.dispose(); });
test('ordinary unknown initial DRAFT is only a server request: denial remains rejected, never assumed eligible', async () => { const h = approvalHarness(balancedUnknown(), true, true); await h.session.openExisting(uuid(1)); assert.equal(await h.session.submit('APPROVE'), false); assert.equal(h.requests.length, 1); assert.equal(h.session.getSnapshot().command.write.phase, 'rejected'); assert.equal(h.session.getSnapshot().command.write.error?.code, 'UNKNOWN_PRICING_FACTS'); assert.equal(h.session.getSnapshot().command.write.result, null); h.session.dispose(); });
test('legacy unknown method remains locally denied, ordinary exact unbalanced payments remain locally denied', async () => { const unknown = balancedUnknown(); for (const [source, ordinary] of [[{ ...unknown, stockBasis: 'RUNTIME_LEDGER' as const }, false], [{ ...unknown, document: { ...unknown.document, settlements: unknown.document.settlements.map((row, i) => i ? row : { ...row, amount: '1' }) } }, true]] as const) {
    const h = approvalHarness(source, ordinary);
    await h.session.openExisting(uuid(1));
    assert.equal(await h.session.submit('APPROVE'), false);
    assert.equal(h.requests.length, 0);
    assert.equal(h.keys, 0);
    h.session.dispose();
} });
test('ordinary unknown approval retains dirty/current-read/status/identity/version fences before key allocation', async () => { for (const mode of ['dirty', 'current', 'approved', 'identity', 'version'] as const) {
    const base = balancedUnknown(), source = mode === 'approved' ? { ...base, document: { ...base.document, header: { ...base.document.header, status: 'APPROVED' as const } } } : mode === 'version' ? { ...base, document: { ...base.document, header: { ...base.document.header, version: Number.MAX_SAFE_INTEGER as typeof base.document.header.version } } } : base;
    const h = approvalHarness(source);
    await h.session.openExisting(uuid(1));
    if (mode === 'dirty')
        h.session.updateInput({ ...h.session.getSnapshot().input!, note: 'unsaved' });
    if (mode === 'current') {
        h.setCurrent({ ...source, document: { ...source.document, header: { ...source.document.header, version: 3 as typeof source.document.header.version } } });
        await h.session.commands.readCurrent();
    }
    if (mode === 'identity')
        h.scope.dispose();
    assert.equal(await h.session.submit('APPROVE'), false, mode);
    assert.equal(h.requests.length, 0, mode);
    assert.equal(h.keys, 0, mode);
    h.session.dispose();
} });
test('ordinary unknown approval unresolved request cannot allocate a second key or dispatch duplicate', async () => { let finish!: (value: Response) => void; const pending = new Promise<Response>(resolve => { finish = resolve; }), h = approvalHarness(balancedUnknown(), true, false, pending); await h.session.openExisting(uuid(1)); const first = h.session.submit('APPROVE'); await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(h.requests.length, 1); assert.equal(await h.session.submit('APPROVE'), false); assert.equal(h.keys, 1); finish(Response.json(result(h.requests[0]!.body))); assert.equal(await first, true); assert.equal(await h.session.submit('APPROVE'), false, 'committed/stale state must be reread'); assert.equal(h.requests.length, 1); h.session.dispose(); });
test('retained NULL-hall date-only and note-only SAVE send only the changed metadata at the original CAS', async () => {
    const base = retained();
    const source = { ...base, document: { ...base.document, header: { ...base.document.header, hallId: null } } };
    for (const change of [{ businessDate: '2026-10-22' }, { note: 'SYNTHETIC note only' }]) {
        const h = approvalHarness(source);
        assert.equal(await h.session.openExisting(source.document.header.id), true);
        assert.equal(h.session.editable, true);
        assert.equal(h.session.canUseExistingProposal, false);
        const input = h.session.getSnapshot().input!;
        const original = draftFromSalesDetail(source);
        assert.equal(h.session.hasDirtyDraft, false);
        assert.equal(await h.session.save(), false);
        assert.equal(h.session.updateInput({ ...input, businessDate: '' }), true);
        assert.equal(h.session.hasDirtyDraft, true);
        assert.equal(h.session.canLeave(), false);
        assert.equal(await h.session.save(), false);
        assert.equal(h.keys, 0);
        assert.deepEqual(h.requests, []);
        assert.equal(h.session.updateInput({ ...input, ...change }), true);
        const saved = h.session.save();
        assert.equal(await h.session.save(), false);
        assert.equal(await saved, true);
        assert.equal(h.keys, 1);
        assert.deepEqual(h.requests, [{
                url: 'https://ordinary.test/api/sales/commands',
                body: { action: 'SAVE', expectedVersion: source.document.header.version, requestKey: 'ordinary:approval:1',
                    draft: { ...original, header: { ...original.header, ...change } } },
            }]);
        h.session.dispose();
    }
    const readOnly = approvalHarness(source, false);
    assert.equal(await readOnly.session.openExisting(source.document.header.id), true);
    assert.equal(readOnly.session.editable, false);
    assert.equal(await readOnly.session.save(), false);
    assert.equal(readOnly.keys, 0);
    assert.deepEqual(readOnly.requests, []);
    readOnly.session.dispose();
});
