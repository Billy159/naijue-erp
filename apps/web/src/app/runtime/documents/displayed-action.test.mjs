import test from 'node:test';
import assert from 'node:assert/strict';
import { submitDisplayedSalesAction, submitDisplayedTransferAction } from './displayed-action.ts';
const id = '00000000-0000-0000-0000-000000000001';
const shown = version => ({ stockBasis: 'RUNTIME_LEDGER', document: { header: { id, version, status: 'DRAFT' } } });
function owners(fresh) { let sends = 0, reads = 0, discards = 0, phase = 'idle'; const workspace = { async openExisting(target) { assert.equal(target, id); reads++; return true; }, getSnapshot() { return { editor: { detail: fresh }, write: { phase } }; }, discardEditor() { discards++; return true; }, async submit() { sends++; phase = 'committed'; return true; } }; const sales = { ...workspace, getSnapshot() { return { command: workspace.getSnapshot() }; } }; return { transfer: { scope: { active: true }, workspace }, sales: { scope: { active: true }, editor: sales }, counts: () => ({ sends, reads, discards }) }; }
test('both native action owners stop when a fresh read differs from the version the user confirmed', async () => { for (const kind of ['sales', 'transfer']) {
    const o = owners(shown(2)), execute = kind === 'sales' ? submitDisplayedSalesAction : submitDisplayedTransferAction;
    assert.equal(await execute(o[kind], shown(1), 'APPROVE'), 'changed');
    assert.deepEqual(o.counts(), { sends: 0, reads: 1, discards: 1 });
} });
test('same displayed version delegates the original action while HISTORY never enters native commands', async () => { for (const kind of ['sales', 'transfer']) {
    const o = owners(shown(1)), execute = kind === 'sales' ? submitDisplayedSalesAction : submitDisplayedTransferAction;
    assert.equal(await execute(o[kind], shown(1), 'APPROVE'), 'committed');
    assert.deepEqual(o.counts(), { sends: 1, reads: 1, discards: 0 });
    const untouched = owners(shown(1));
    assert.equal(await execute(untouched[kind], { ...shown(1), stockBasis: 'CUTOFF_HISTORY' }, 'VOID'), 'failed');
    assert.deepEqual(untouched.counts(), { sends: 0, reads: 0, discards: 0 });
} });
