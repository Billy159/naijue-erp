#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureWorktreeNodeModules } from '../worktree-deps.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
ensureWorktreeNodeModules(ROOT);
const [{ build }, { buildProductionHost }] = await Promise.all([
  import('esbuild'),
  import('../../apps/web/build-production-host.mjs'),
]);

const BUILD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

export async function pruneOldReleases(outDir, keepBuildIds = 3, protectedBuildId = '') {
  if (!Number.isInteger(keepBuildIds) || keepBuildIds <= 0) return [];
  let entries;
  try {
    entries = await readdir(outDir);
  } catch {
    return [];
  }
  const groups = new Map();
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    let bid = '';
    let kind = '';
    if (name.endsWith('.tar.gz')) {
      bid = name.slice(0, -7);
      kind = 'tarball';
    } else if (name.endsWith('.sha256')) {
      bid = name.slice(0, -7);
      kind = 'sha256';
    } else {
      bid = name;
      kind = 'dir';
    }
    if (!BUILD_ID_RE.test(bid)) continue;
    const full = path.join(outDir, name);
    const st = await stat(full).catch(() => null);
    if (!st) continue;
    if (kind === 'dir') {
      if (!st.isDirectory()) continue;
      const relJson = await stat(path.join(full, 'release.json')).catch(() => null);
      if (!relJson || !relJson.isFile()) continue;
    } else if (!st.isFile()) {
      continue;
    }
    const prev = groups.get(bid) ?? { mtimeMs: 0, paths: [], hasDirManifest: false, hasTar: false, hasSha: false };
    prev.mtimeMs = Math.max(prev.mtimeMs, st.mtimeMs);
    prev.paths.push(full);
    if (kind === 'dir') prev.hasDirManifest = true;
    if (kind === 'tarball') prev.hasTar = true;
    if (kind === 'sha256') prev.hasSha = true;
    groups.set(bid, prev);
  }
  // Only treat entries with genuine release attestation (stageDir/release.json OR paired .tar.gz+.sha256) as release groups
  const validGroups = [...groups.entries()].filter(
    ([, info]) => info.hasDirManifest || (info.hasTar && info.hasSha),
  );
  const ordered = validGroups.sort((a, b) => b[1].mtimeMs - a[1].mtimeMs);
  const pruned = [];
  for (const [bid, info] of ordered.slice(keepBuildIds)) {
    if (bid === protectedBuildId) continue;
    for (const p of info.paths) {
      await rm(p, { recursive: true, force: true });
    }
    pruned.push(bid);
  }
  return pruned;
}

function parseArgs(argv) {
  let buildId = '';
  let outDir = path.join(ROOT, 'dist/releases');
  let allowDirty = false;
  let keepReleases = 3;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--build-id') buildId = argv[++i] ?? '';
    else if (arg === '--out-dir') outDir = path.resolve(argv[++i] ?? '');
    else if (arg === '--allow-dirty') allowDirty = true;
    else if (arg === '--keep-releases') keepReleases = Number.parseInt(argv[++i] ?? '3', 10);
    else throw new TypeError(`Unknown argument: ${arg}`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(buildId)) {
    throw new TypeError('Usage: build-release.mjs --build-id <A-Za-z0-9_-> [--out-dir <dir>] [--keep-releases <N>]');
  }
  return { buildId, outDir, allowDirty, keepReleases };
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

export async function buildRelease({ buildId, outDir, allowDirty = false, keepReleases = 3 }) {
  const dirty = git(['status', '--porcelain']);
  if (!allowDirty && dirty) {
    throw new Error(`Working tree has uncommitted changes. Commit before building release:\n${dirty}`);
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

  for (const asset of ['buying-scout.html', 'buying-scout.js']) {
    if (!web.outputs.some(output => output.path === asset && output.bytes > 0)) {
      throw new Error('Missing buying scout mobile asset: ' + asset);
    }
  }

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

  await mkdir(path.join(stageDir, 'backend/assets/fonts'), { recursive: true });
  await copyFile(path.join(ROOT, 'apps/api/assets/fonts/NotoSansSC-Medium.otf'), path.join(stageDir, 'backend/assets/fonts/NotoSansSC-Medium.otf'));

  const manifest = {
    schemaVersion: 1,
    buildId,
    sourceCommit,
    dirty: Boolean(dirty),
    builtAt: new Date().toISOString(),
    entry: 'backend/serve-main.mjs',
    webRoot: 'web',
    webOutputs: web.outputs.length,
    migrations: [],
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
  const prunedReleases = await pruneOldReleases(outDir, keepReleases, buildId);

  return { buildId, sourceCommit, stageDir, tarball, shaFile, sha256: digest, bytes: bytes.length, prunedReleases };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await buildRelease(opts);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
