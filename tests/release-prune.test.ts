import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

type PruneOldReleases = (outDir: string, keepReleases: number, currentBuildId: string) => Promise<string[]>;

const DUMMY_SHA = 'a'.repeat(64);

test('pruneOldReleases keeps latest N verified releases, ignores unrelated dirs/files and broken symlinks', async () => {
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
      await writeFile(path.join(relDir, 'release.json'), JSON.stringify({ schemaVersion: 1, buildId: bid }));
      await writeFile(tarPath, 'tar');
      await writeFile(shaPath, `${DUMMY_SHA}  ${bid}.tar.gz\n`);
      const ts = 1_700_000_000 + i * 100;
      await utimes(relDir, ts, ts);
      await utimes(tarPath, ts, ts);
      await utimes(shaPath, ts, ts);
    }

    // Unrelated directories matching BUILD_ID_RE (both older and newer than releases) must neither be deleted nor consume keep slots.
    const oldUnrelatedDir = path.join(dir, 'backups');
    const newUnrelatedDir = path.join(dir, 'notes');
    await mkdir(oldUnrelatedDir);
    await writeFile(path.join(oldUnrelatedDir, 'keep.txt'), 'important');
    await utimes(oldUnrelatedDir, 1_600_000_000, 1_600_000_000);
    await mkdir(newUnrelatedDir);
    await writeFile(path.join(newUnrelatedDir, 'memo.txt'), 'recent');
    await utimes(newUnrelatedDir, 1_900_000_000, 1_900_000_000);
    await writeFile(path.join(dir, 'README.md'), 'keep unrelated file');

    // A dangling symlink (e.g. "latest" -> missing target) must not cause ENOENT or get deleted.
    const danglingLink = path.join(dir, 'latest');
    await symlink(path.join(dir, 'nonexistent-release-target'), danglingLink);

    const removed = await pruneOldReleases(dir, 3, 'rel-001');
    assert.deepEqual(removed.sort(), ['rel-002']);

    const remaining = (await readdir(dir)).sort();
    assert.ok(remaining.includes('README.md'), 'unrelated file must be preserved');
    assert.ok(remaining.includes('backups'), 'older unrelated directory must never be pruned');
    assert.ok(remaining.includes('notes'), 'newer unrelated directory must never be pruned');
    assert.ok((await lstat(danglingLink)).isSymbolicLink(), 'dangling symlink must be preserved without error');
    assert.ok(remaining.includes('rel-001'), 'currentBuildId must never be pruned');
    assert.ok(remaining.includes('rel-003') && remaining.includes('rel-004') && remaining.includes('rel-005'));
    assert.ok(!remaining.includes('rel-002') && !remaining.includes('rel-002.tar.gz') && !remaining.includes('rel-002.sha256'));

    await assert.rejects(() => pruneOldReleases(dir, 0, 'rel-005'), TypeError);
    await assert.rejects(() => pruneOldReleases(dir, Number.NaN, 'rel-005'), TypeError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
