#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { buildProductionHost } from '../../apps/web/demo-replica/build-production-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function parseArgs(argv) {
  let buildId = '';
  let outDir = path.join(ROOT, 'dist/releases');
  let allowDirty = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--build-id') buildId = argv[++i] ?? '';
    else if (arg === '--out-dir') outDir = path.resolve(argv[++i] ?? '');
    else if (arg === '--allow-dirty') allowDirty = true;
    else throw new TypeError(`Unknown argument: ${arg}`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(buildId)) {
    throw new TypeError('Usage: build-release.mjs --build-id <A-Za-z0-9_-> [--out-dir <dir>]');
  }
  return { buildId, outDir, allowDirty };
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

export async function buildRelease({ buildId, outDir, allowDirty = false }) {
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
    define: { 'import.meta.exact35': 'true' },
    minifySyntax: true,
    sourcemap: false,
    logLevel: 'warning',
    plugins: [{
      name: 'stub-legacy-install-boundaries',
      setup(b) {
        b.onResolve({ filter: /(?:fresh35-host-session|whole-sales-admission-v1)\.mjs$/ }, args => ({ path: args.path, namespace: 'legacy-stub' }));
        b.onLoad({ filter: /.*/, namespace: 'legacy-stub' }, () => ({
          contents: [
            'const unused = () => { throw new Error("Legacy install boundary is unused in unified serve-main runtime"); };',
            'export const admitFresh35SyntheticOrdinaryPoolV1 = unused;',
            'export const admitFresh35OrdinaryPoolV2 = unused;',
            'export const admitFresh35CompactZeroOrdinaryPoolV2 = unused;',
            'export const describeFresh35OrdinaryAdmissionV2 = unused;',
            'export const closeFresh35OrdinaryAdmissionV2 = unused;',
            'export const assertFresh35OrdinaryLeaseV2 = unused;',
            'export const assertFresh35OrdinaryAdmissionCurrentV2 = unused;',
            'export const consumeFresh35VerificationV1 = unused;',
            'export const assertWholeSalesAdmissionV1 = unused;',
          ].join('\n'),
          loader: 'js',
        }));
      },
    }],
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

  return { buildId, sourceCommit, stageDir, tarball, shaFile, sha256: digest, bytes: bytes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await buildRelease(opts);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
