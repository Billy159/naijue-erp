import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

type PruneOldReleases = (outDir: string, keepReleases: number, currentBuildId: string) => Promise<string[]>;

test('pruneOldReleases keeps latest N releases, preserves currentBuildId and ignores unrelated files', async () => {
  const buildReleaseUrl = new URL('../scripts/release/build-release.mjs', import.meta.url).href;
  const { pruneOldReleases } = (await import(buildReleaseUrl)) as { pruneOldReleases: PruneOldReleases };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naijue-release-prune-'));
  try {
    const ids = ['rel-001', 'rel-002', 'rel-003', 'rel-004', 'rel-005'];
    for (let i = 0; i < ids.length; i++) {
      const bid = ids[i]!;
      const relDir = path.join(dir, bid);
      const tarPath = path.join(dir, `${bid}.tar.gz`);
      const shaPath = path.join(dir, `${bid}.sha256`);
      await mkdir(relDir);
      await writeFile(path.join(relDir, 'release.json'), '{}');
      await writeFile(tarPath, 'tar');
      await writeFile(shaPath, 'sha');
      const ts = 1_700_000_000 + i * 100;
      await utimes(relDir, ts, ts);
      await utimes(tarPath, ts, ts);
      await utimes(shaPath, ts, ts);
    }
    await writeFile(path.join(dir, 'README.md'), 'keep unrelated file');

    const removed = await pruneOldReleases(dir, 3, 'rel-001');
    assert.deepEqual(removed.sort(), ['rel-002']);

    const remaining = (await readdir(dir)).sort();
    assert.ok(remaining.includes('README.md'), 'unrelated file must be preserved');
    assert.ok(remaining.includes('rel-001'), 'currentBuildId must never be pruned');
    assert.ok(remaining.includes('rel-003') && remaining.includes('rel-004') && remaining.includes('rel-005'));
    assert.ok(!remaining.includes('rel-002') && !remaining.includes('rel-002.tar.gz') && !remaining.includes('rel-002.sha256'));

    await assert.rejects(() => pruneOldReleases(dir, 0, 'rel-005'), TypeError);
    await assert.rejects(() => pruneOldReleases(dir, Number.NaN, 'rel-005'), TypeError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
