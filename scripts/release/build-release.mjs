#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { buildProductionHost } from '../../apps/web/build-production-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

function parseArgs(argv) {
  let buildId = '';
  let outDir = path.join(ROOT, 'dist/releases');
  let allowDirty = false;
  let keepReleases = 5;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--build-id') buildId = argv[++i] ?? '';
    else if (arg === '--out-dir') outDir = path.resolve(argv[++i] ?? '');
    else if (arg === '--allow-dirty') allowDirty = true;
    else if (arg === '--keep') {
      const rawKeep = argv[++i] ?? '';
      if (!/^[1-9]\d*$/.test(rawKeep)) {
        throw new TypeError(`Invalid --keep value '${rawKeep}': must be a positive integer.`);
      }
      keepReleases = Number(rawKeep);
    }
    else throw new TypeError(`Unknown argument: ${arg}`);
  }
  if (!BUILD_ID_RE.test(buildId)) {
    throw new TypeError('Usage: build-release.mjs --build-id <A-Za-z0-9_-> [--out-dir <dir>] [--keep <n>]');
  }
  return { buildId, outDir, allowDirty, keepReleases };
}

export async function pruneOldReleases(outDir, keepReleases, currentBuildId) {
  if (!Number.isInteger(keepReleases) || keepReleases < 1) {
    throw new TypeError(`Invalid keepReleases '${keepReleases}': must be an integer >= 1.`);
  }
  const entries = await readdir(outDir);
  const groups = new Map();
  for (const name of entries) {
    const bid = name.endsWith('.tar.gz') || name.endsWith('.sha256') ? name.slice(0, -7) : name;
    if (!BUILD_ID_RE.test(bid)) continue;
    const full = path.join(outDir, name);
    const info = await stat(full);
    const isReleaseArtifact =
      (info.isDirectory() && name === bid) ||
      (info.isFile() && (name === `${bid}.tar.gz` || name === `${bid}.sha256`));
    if (!isReleaseArtifact) continue;
    const prev = groups.get(bid) ?? { mtime: 0, paths: [] };
    prev.mtime = Math.max(prev.mtime, info.mtimeMs);
    prev.paths.push(full);
    groups.set(bid, prev);
  }
  const ordered = [...groups.entries()].sort((a, b) => b[1].mtime - a[1].mtime);
  const removedBuildIds = [];
  for (const [bid, meta] of ordered.slice(keepReleases)) {
    if (bid === currentBuildId) continue;
    for (const itemPath of meta.paths) {
      await rm(itemPath, { recursive: true, force: true });
    }
    removedBuildIds.push(bid);
  }
  return removedBuildIds;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

export async function buildRelease({ buildId, outDir, allowDirty = false, keepReleases = 5 }) {
  if (!allowDirty) {
    const dirty = git(['status', '--porcelain']);
    if (dirty) {
      throw new Error(`Working tree has uncommitted changes. Commit before building release:\n${dirty}`);
    }
  }
  const sourceCommit = git(['rev-parse', 'HEAD']);
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) {
    throw new Error(`Invalid HEAD commit: ${sourceCommit}`);
  }

  await mkdir(outDir, { recursive: true });
  const stageDir = path.join(outDir, buildId);
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  const publicTemplate = JSON.parse(await readFile(path.join(ROOT, 'config/public-host.json'), 'utf8'));
  const publicConfig = {
    ...publicTemplate,
    assets: { basePath: `/assets/${buildId}/` },
  };

  const web = await buildProductionHost({
    configuration: publicConfig,
    outdir: path.join(stageDir, 'web'),
    sourceCheckpoint: sourceCommit,
  });

  await mkdir(path.join(stageDir, 'backend'), { recursive: true });
  await build({
    absWorkingDir: ROOT,
    entryPoints: ['apps/api/src/serve-main.ts'],
    outfile: path.join(stageDir, 'backend/serve-main.mjs'),
    bundle: true,
    packages: 'external',
    platform: 'node',
    target: 'node24',
    format: 'esm',
    minifySyntax: true,
    sourcemap: false,
    logLevel: 'warning',
  });

  const manifest = {
    schemaVersion: 1,
    buildId,
    sourceCommit,
    builtAt: new Date().toISOString(),
    entry: 'backend/serve-main.mjs',
    webRoot: 'web',
    webOutputs: web.outputs.length,
  };
  await writeFile(path.join(stageDir, 'release.json'), JSON.stringify(manifest, null, 2) + '\n');

  const tarball = path.join(outDir, `${buildId}.tar.gz`);
  const shaFile = path.join(outDir, `${buildId}.sha256`);
  await rm(tarball, { force: true });
  execFileSync('tar', ['-czf', tarball, '-C', outDir, buildId], {
    stdio: 'inherit',
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  const bytes = await readFile(tarball);
  const digest = createHash('sha256').update(bytes).digest('hex');
  await writeFile(shaFile, `${digest}  ${buildId}.tar.gz\n`);
  await pruneOldReleases(outDir, keepReleases, buildId);

  return { buildId, sourceCommit, stageDir, tarball, shaFile, sha256: digest, bytes: bytes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await buildRelease(opts);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
