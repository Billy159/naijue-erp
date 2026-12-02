import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFrozenSourceReference } from './frozen-source-reference.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const frozenDemoRepo = path.resolve(repository, '..', '奈爵服饰-8877-Demo');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'erp-frozen-eight-'));

try {
  await test('default frozen demo repository resolves exact git commit evidence and rejects traversal', async () => {
    const evidence = await resolveFrozenSourceReference({ repository, defaultRepository: frozenDemoRepo });
    assert.equal(evidence.kind, 'exact-git-commit');
    assert.match(await evidence.order(), /styles\.css/);
    await assert.rejects(() => evidence.original('../app.js'));
  });

  await test('an existing directory without Git history fails closed instead of fabricating evidence', async () => {
    const existing = path.join(temporary, 'existing-default');
    await mkdir(existing);
    const evidence = await resolveFrozenSourceReference({ repository, defaultRepository: existing });
    assert.equal(evidence.kind, 'exact-git-commit');
    await assert.rejects(() => evidence.original('styles.css'));
  });

  await test('explicit invalid fixture directory fails closed with ENOENT', async () => {
    await assert.rejects(
      () => resolveFrozenSourceReference({ repository, defaultRepository: path.join(temporary, 'absent'), explicitDirectory: path.join(temporary, 'bad-explicit') }),
      { code: 'ENOENT' },
    );
  });
} finally {
  await rm(temporary, { recursive: true, force: true });
}
