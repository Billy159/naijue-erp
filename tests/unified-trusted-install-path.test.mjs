import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTrustedRootPath } from '../scripts/release/unified-install/trusted-install-path.mjs';
const meta = (dir = true) => ({ uid: 0, mode: dir ? 0o40755 : 0o100755, isSymbolicLink: () => false, isDirectory: () => dir, isFile: () => !dir });
test('every executable ancestor must be root owned, nonwritable and not a link', async () => { const paths = []; await assertTrustedRootPath('/opt/erp/bin/psql', async (p) => { paths.push(p); return meta(p !== '/opt/erp/bin/psql'); }); assert.deepEqual(paths, ['/', '/opt', '/opt/erp', '/opt/erp/bin', '/opt/erp/bin/psql']); for (const bad of [{ uid: 1000 }, { mode: 0o40777 }, { isSymbolicLink: () => true }])
    await assert.rejects(assertTrustedRootPath('/opt/erp/bin/psql', async (p) => p === '/opt' ? { ...meta(), ...bad } : meta(p !== '/opt/erp/bin/psql'))); await assert.rejects(assertTrustedRootPath('../psql', async () => meta())); });
test('an unrelated root executable cannot pretend to be the installer psql', async () => { const { requireFixedPsql, TRUSTED_PSQL_PATH } = await import('../scripts/release/unified-install/trusted-install-path.mjs'); assert.doesNotThrow(() => requireFixedPsql(TRUSTED_PSQL_PATH)); for (const p of ['/usr/bin/true', '/bin/true', '/tmp/psql', '/usr/bin/psql'])
    assert.throws(() => requireFixedPsql(p)); });
