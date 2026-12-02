import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadLauncherSourceContract, describeLauncherSourceContract, validateLauncherIdentityDraft, verifyDisposableClusterReceipt, launchNormalizationExperiment } from './integration/bootstrap-normalization-equivalence/launcher-identity-contract.mjs';
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const token = await loadLauncherSourceContract(root), spec = describeLauncherSourceContract(token);
const nonce = 'a'.repeat(64), dir = '/tmp/erp-norm-' + nonce.slice(0, 16), name = 'synthetic_normalization_' + nonce.slice(0, 16);
const draft = { format: 'DISPOSABLE_PG_LAUNCHER_IDENTITY_DRAFT_V1', runNonce: nonce, fixtureSha256: spec.fixtureSha256, sourcePinsSha256: spec.sourcePinsSha256, launcher: { executable: '/usr/bin/node', sha256: '1'.repeat(64), uid: 1000, pid: 101, startIdentity: '100' }, process: { executable: '/usr/lib/postgresql/17/bin/postgres', sha256: '2'.repeat(64), uid: 1000, pid: 102, parentPid: 101, startIdentity: '200', dataDirectory: dir + '/data', socketDirectory: dir + '/socket', port: 55432, serverVersion: '170011' }, directory: { root: dir, data: dir + '/data', socket: dir + '/socket', uid: 1000, device: '1', inode: '10', mode: '0700', symlink: false, priorContents: 'EMPTY', creationMethod: 'INITDB_NEW_DIRECTORY_ONLY', restoredFrom: null }, connection: { transport: 'UNIX_SOCKET', host: dir + '/socket', port: 55432, database: name, user: 'normalization_owner', sessionUser: 'normalization_owner', backendPid: 103 }, cluster: { systemIdentifier: '123456', dataDirectory: dir + '/data', postmasterPid: 102, postmasterStartIdentity: '200', serverVersion: '170011', inventory: ['postgres', name, 'template0', 'template1'].map(name => ({ name, userRelations: 0, userRoutines: 0, subscriptions: 0, foreignServers: 0, extensions: ['plpgsql'], userSchemas: ['public'] })) }, database: { name, oid: '16384', systemIdentifier: '123456', backendPid: 103, user: 'normalization_owner', sessionUser: 'normalization_owner', ordinaryRole: true, roleMemberships: [], eventTriggers: 0, applicationSchemaPresent: false, transactionState: 'IDLE' }, environment: { LANG: 'C', LC_ALL: 'C', TZ: 'UTC' }, observer: { format: 'INDEPENDENT_OBSERVER_NOT_IMPLEMENTED', receipt: null, authenticated: false }, executionEnabled: false };
test('self-consistent synthetic claims validate structurally but never authenticate or allow execution', () => { const result = validateLauncherIdentityDraft(JSON.stringify(draft), token); assert.equal(result.structurallyValidDraft, true); assert.equal(result.identityAuthenticated, false); assert.equal(result.receiptAccepted, false); assert.equal(result.executionEnabled, false); });
test('identity joins reject cross-process directory database cluster and backend mismatches', () => {
    for (const change of [x => x.process.parentPid++, x => x.process.uid++, x => x.cluster.postmasterPid++, x => x.cluster.postmasterStartIdentity = '201', x => x.cluster.systemIdentifier = '999', x => x.database.backendPid++, x => x.directory.data = '/tmp/other', x => x.connection.database = 'postgres', x => x.runNonce = 'b'.repeat(64)]) {
        const x = structuredClone(draft);
        change(x);
        assert.throws(() => validateLauncherIdentityDraft(JSON.stringify(x), token));
    }
});
test('remote/loopback endpoints, populated databases, unexpected env and reused directories fail closed', () => {
    for (const change of [x => x.connection.host = 'remote.example', x => x.connection.host = '127.0.0.1', x => x.connection.transport = 'TCP', x => x.cluster.inventory[0].userRelations = 1, x => x.cluster.inventory[1].userRoutines = 1, x => x.cluster.inventory.push({ ...x.cluster.inventory[0], name: 'real' }), x => x.environment.PGHOST = 'localhost', x => x.environment.NODE_OPTIONS = '--import=evil', x => x.environment.PATH = '/tmp', x => x.directory.symlink = true, x => x.directory.restoredFrom = 'backup', x => x.directory.mode = '0777', x => x.directory.priorContents = 'UNKNOWN']) {
        const x = structuredClone(draft);
        change(x);
        assert.throws(() => validateLauncherIdentityDraft(JSON.stringify(x), token));
    }
});
test('forged receipt, observation claims, missing fields, extra keys, duplicates and unknown tokens rejected', () => {
    for (const change of [x => x.observer.receipt = { approved: true }, x => x.observer.authenticated = true, x => x.executionEnabled = true, x => delete x.database, x => x.extra = true, x => x.fixtureSha256 = '0'.repeat(64)]) {
        const x = structuredClone(draft);
        change(x);
        assert.throws(() => validateLauncherIdentityDraft(JSON.stringify(x), token));
    }
    assert.throws(() => validateLauncherIdentityDraft(JSON.stringify(draft), {}), /GENUINE/);
    assert.throws(() => validateLauncherIdentityDraft(JSON.stringify(draft).replace('{', '{"format":"duplicate",'), token));
});
test('live verification and launcher reject every receipt before inspecting arguments', async () => {
    let touched = 0;
    const poison = new Proxy({}, { get() { touched++; throw Error('TOUCHED'); } });
    for (const value of [undefined, null, {}, draft, token, poison]) {
        await assert.rejects(verifyDisposableClusterReceipt(value), /OBSERVER_UNIMPLEMENTED/);
        await assert.rejects(launchNormalizationExperiment(value), /OBSERVER_UNIMPLEMENTED/);
    }
    assert.equal(touched, 0);
});
test('server versions require strings, including when process and cluster supply matching numbers', () => {
    for (const version of [170011, null, true, {}, ['170011']]) {
        const x = structuredClone(draft);
        x.process.serverVersion = version;
        x.cluster.serverVersion = version;
        assert.throws(() => validateLauncherIdentityDraft(JSON.stringify(x), token));
    }
});
