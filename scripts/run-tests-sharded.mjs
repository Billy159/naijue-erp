#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureWorktreeNodeModules } from './worktree-deps.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
ensureWorktreeNodeModules(ROOT);

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const rawPatterns = (pkg.scripts?.test_patterns ?? '')
  ? pkg.scripts.test_patterns
  : [
      'tests/*.test.ts',
      'packages/application/src/*.test.ts',
      'packages/authentication/src/*.test.ts',
      'apps/api/src/*.test.ts',
      'apps/web/tests/*.test.ts',
      'apps/web/src/loading/*.test.ts',
      'apps/web/src/components/*.test.ts',
      'apps/web/src/inventory/*.test.ts',
      'apps/web/src/inventory/windowing/*.test.ts',
      'apps/web/src/transport/*.test.ts',
      'apps/web/src/authentication/*.test.ts',
      'apps/web/src/sales/*.test.ts',
      'apps/web/src/sales/commands/*.test.ts',
      'apps/web/src/parties/*.test.ts',
      'apps/web/src/transfers/*.test.ts',
      'apps/web/src/transfers/commands/*.test.ts',
      'apps/web/src/current-form/*.test.ts',
      'apps/web/src/production-host/*.test.ts',
      'apps/web/src/payment-settings/*.test.ts',
      'apps/web/src/staff-settings/*.test.ts',
      'apps/web/src/product-categories/*.test.ts',
      'apps/web/src/product-settings/colors/*.test.ts',
      'apps/web/src/product-settings/size-groups/*.test.ts',
      'apps/web/src/products/*.test.ts',
      'apps/web/src/settings/stores/*.test.ts',
      'apps/web/src/labels/*.test.ts',
    ];

const explicitArgs = process.argv.slice(2);
const patterns = explicitArgs.length > 0 ? explicitArgs : rawPatterns;
const allFiles = [...new Set(patterns.flatMap(p => globSync(p, { cwd: ROOT })))].sort();

if (allFiles.length === 0) {
  console.error('No test files matched.');
  process.exit(1);
}

// Subprocess-heavy integration suites run on dedicated solo workers so they never serialize behind each other
const SOLO_HEAVY_SUITES = new Set([
  'tests/release-gate.test.ts',
  'apps/web/src/components/slip-print.test.ts',
]);

const soloFiles = allFiles.filter(f => SOLO_HEAVY_SUITES.has(f));
const fastFiles = allFiles.filter(f => !SOLO_HEAVY_SUITES.has(f));

const totalWorkers = Math.max(2, Math.min(8, os.availableParallelism()));
const fastWorkerCount = Math.max(1, totalWorkers - soloFiles.length);
const shards = [
  ...soloFiles.map(f => [f]),
  ...Array.from({ length: fastWorkerCount }, () => []),
];
fastFiles.forEach((file, index) => {
  shards[soloFiles.length + (index % fastWorkerCount)].push(file);
});

const activeShards = shards.filter(list => list.length > 0);
const started = Date.now();

const results = await Promise.all(
  activeShards.map(
    (files, idx) =>
      new Promise((resolve, reject) => {
        const s0 = Date.now();
        const child = spawn(process.execPath, ['--test', '--test-isolation=none', ...files], {
          cwd: ROOT,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        child.stdout.on('data', chunk => {
          out += chunk;
        });
        child.stderr.on('data', chunk => {
          err += chunk;
        });
        child.on('error', reject);
        child.on('close', code => {
          const pass = Number(out.match(/ℹ pass (\d+)/)?.[1] ?? 0);
          const fail = Number(out.match(/ℹ fail (\d+)/)?.[1] ?? 0);
          const skipped = Number(out.match(/ℹ skipped (\d+)/)?.[1] ?? 0);
          resolve({ idx, code: code ?? 1, ms: Date.now() - s0, files, pass, fail, skipped, out, err });
        });
      }),
  ),
);

let totalPass = 0;
let totalFail = 0;
let totalSkipped = 0;
let failedAny = false;

for (const r of results) {
  totalPass += r.pass;
  totalFail += r.fail;
  totalSkipped += r.skipped;
  if (r.code !== 0 || r.fail > 0) {
    failedAny = true;
    process.stderr.write(`\n=== [FAIL] Test shard #${r.idx + 1} (${(r.ms / 1000).toFixed(2)}s, exit=${r.code}) ===\n`);
    if (r.out) process.stderr.write(r.out);
    if (r.err) process.stderr.write(r.err);
  }
}

const wallSec = ((Date.now() - started) / 1000).toFixed(2);
if (failedAny) {
  process.stderr.write(`FAIL tests: pass=${totalPass} fail=${totalFail} skipped=${totalSkipped} (${wallSec}s)\n`);
  process.exit(1);
}

process.stdout.write(
  `PASS sharded tests: ${allFiles.length} files across ${activeShards.length} workers, pass=${totalPass} skipped=${totalSkipped} fail=0 (${wallSec}s)\n`,
);
