import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishInstallationRecord } from '../scripts/release/unified-install/publish-installation-record.mjs';
test('record publication is complete and no-overwrite, failed write only removes own temporary file', async () => { const dir = await mkdtemp(join(tmpdir(), 'whole-record-test-')); try {
    const path = join(dir, 'record');
    await publishInstallationRecord(path, 'complete\n');
    assert.equal(await readFile(path, 'utf8'), 'complete\n');
    await assert.rejects(publishInstallationRecord(path, 'replacement'));
    assert.equal(await readFile(path, 'utf8'), 'complete\n');
    await assert.rejects(publishInstallationRecord(join(dir, 'bad'), Symbol('invalid text')));
    assert.deepEqual(await readdir(dir), ['record']);
}
finally {
    await rm(dir, { recursive: true, force: true });
} });
