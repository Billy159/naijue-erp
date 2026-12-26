#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureWorktreeNodeModules, worktreeTscCacheDir } from './worktree-deps.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
ensureWorktreeNodeModules(ROOT);
const TSC = path.join(ROOT, 'node_modules/.bin/tsc');
const CACHE_DIR = worktreeTscCacheDir(ROOT);

const rawArgs = process.argv.slice(2);
const typecheckOnly = rawArgs.includes('--typecheck-only');
const tsconfigs = rawArgs.filter(arg => arg !== '--typecheck-only');
const projects = tsconfigs.length > 0
  ? tsconfigs
  : ['tsconfig.json', 'apps/web/tsconfig.json'];

function slugFor(relPath) {
  return relPath.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function run(label, cmd, args, { inheritStdio = false } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(cmd, args, {
      cwd: ROOT,
      stdio: inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    if (!inheritStdio) {
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
    }
    child.on('error', reject);
    child.on('close', code => {
      const sec = ((Date.now() - started) / 1000).toFixed(2);
      if (code !== 0) {
        if (out) process.stdout.write(`[${label}]\n${out}`);
        if (err) process.stderr.write(`[${label}]\n${err}`);
        reject(new Error(`${label} failed with exit code ${code} (${sec}s)`));
      } else {
        process.stdout.write(`PASS ${label} (${sec}s)\n`);
        resolve();
      }
    });
  });
}

function tscNoEmitJob(tsconfigRel) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const buildInfo = path.join(CACHE_DIR, `${slugFor(tsconfigRel)}.tsbuildinfo`);
  return run(`tsc:${tsconfigRel}`, TSC, [
    '--noEmit',
    '--incremental',
    '--tsBuildInfoFile',
    buildInfo,
    '-p',
    tsconfigRel,
  ]);
}

if (typecheckOnly) {
  await Promise.all(projects.map(tscNoEmitJob));
} else {
  // Stage 0: fast lock/dependency integrity check
  await run('check:dependencies', process.execPath, ['scripts/verify-dependencies.mjs']);
  // Stage 1: run disjoint root+web incremental typechecks, native smoke check, and sharded unit tests concurrently
  await Promise.all([
    ...projects.map(tscNoEmitJob),
    run('smoke:build', process.execPath, ['scripts/smoke-build.mjs']),
    run('test', 'npm', ['test'], { inheritStdio: true }),
  ]);
}
