import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installSalesModuleBoundary } from '../scripts/release/unified-install/whole-sales-module-boundary.mjs';
test('missing local pg cannot fall back to ancestor node_modules or execute its code', async () => { const temp = await mkdtemp(join(tmpdir(), 'sales-resolution-')), root = join(temp, 'source'); let hook; try {
    await mkdir(root);
    await mkdir(join(temp, 'node_modules/pg'), { recursive: true });
    await writeFile(join(temp, 'node_modules/pg/package.json'), '{}');
    await writeFile(join(temp, 'node_modules/pg/index.js'), 'globalThis.salesUntrustedExecuted=true; module.exports={}');
    await writeFile(join(root, 'entry.mjs'), "import pg from 'pg'; export default pg");
    hook = installSalesModuleBoundary(root);
    await assert.rejects(import(pathToFileURL(join(root, 'entry.mjs')).href), /SALES_INSTALL_DEPENDENCY_OUTSIDE_ROOT/);
    assert.equal(globalThis.salesUntrustedExecuted, undefined);
}
finally {
    hook?.deregister();
    await rm(temp, { recursive: true, force: true });
} });
test('local dependency may execute but its transitive CommonJS ancestor fallback may not', async () => { const temp = await mkdtemp(join(tmpdir(), 'sales-resolution-')), root = join(temp, 'source'); let hook; try {
    await mkdir(join(root, 'node_modules/pg'), { recursive: true });
    await mkdir(join(temp, 'node_modules/untrusted'), { recursive: true });
    await writeFile(join(root, 'node_modules/pg/package.json'), '{}');
    await writeFile(join(root, 'node_modules/pg/index.js'), "module.exports=require('untrusted')");
    await writeFile(join(temp, 'node_modules/untrusted/package.json'), '{}');
    await writeFile(join(temp, 'node_modules/untrusted/index.js'), 'globalThis.salesUntrustedExecuted=true');
    await writeFile(join(root, 'entry.mjs'), "import pg from 'pg'; export default pg");
    hook = installSalesModuleBoundary(root);
    await assert.rejects(import(pathToFileURL(join(root, 'entry.mjs')).href), /SALES_INSTALL_DEPENDENCY_OUTSIDE_ROOT/);
    assert.equal(globalThis.salesUntrustedExecuted, undefined);
}
finally {
    hook?.deregister();
    await rm(temp, { recursive: true, force: true });
} });
